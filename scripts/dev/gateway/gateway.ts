import { createServer, type AddressInfo, type Server, type Socket } from "node:net"
import type { Document } from "mongodb"
import { MSG_FLAGS, MessageReader, MAX_MESSAGE_SIZE, command, decode, type Packet } from "./decode"
import { legacyReply, msgReply } from "./encode"

/**
 * the only namespace taka-upload writes to, and the only one the gateway takes
 */
export const DATABASE = "takatime"
export const COLLECTION = "logs"

/**
 * largest batch the gateway takes, taka-upload never sends more than 50
 */
export const MAX_BATCH = 1000

/**
 * what became of a forwarded batch
 *
 * stored counts every entry the server is done with, including ones it already had or dropped as invalid,
 * so taka-upload clears them from its queue instead of sending them forever
 */
export type Forwarded = { ok: true; stored: number } | { ok: false; reason: string; code: keyof typeof CODES }

/**
 * sends a batch of logs on, e.g to takaweb over https
 */
export type Forward = (documents: Document[]) => Promise<Forwarded>

/**
 * mongo error codes the gateway answers with, none of them make drivers think the server changed state
 */
export const CODES = {
  BadValue: 2,
  HostUnreachable: 6,
  Unauthorized: 13,
  AuthenticationFailed: 18,
  CommandNotFound: 59,
  UnsupportedOpQueryCommand: 352,
} as const

export type GatewayOptions = {
  forward: Forward

  /**
   * port to listen on, a free one by default
   */
  port?: number

  /**
   * where problems are reported, nowhere by default
   */
  log?: (message: string) => void

  /**
   * drop connections idle for this long, in ms
   */
  idle?: number
}

/**
 * what the gateway claims to be, a standalone mongo 8.0
 */
const WIRE_VERSION = 25
const MAX_BSON_SIZE = 16 * 1024 * 1024

/**
 * an error reply
 *
 * @param code error name
 * @param errmsg what went wrong
 *
 * @returns {Document} reply
 */
const failure = (code: keyof typeof CODES, errmsg: string): Document => ({
  ok: 0,
  errmsg,
  code: CODES[code],
  codeName: code,
})

/**
 * a local stand-in for mongo that takes `taka-upload`'s inserts and nothing else
 *
 * it only ever listens on loopback, and answers the handshake as a standalone server with no auth or compression
 * and without a topologyVersion, so drivers poll it instead of keeping a streaming monitor open
 */
export class Gateway {
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  private readonly options: Required<Omit<GatewayOptions, "port">> & { port: number }
  private requestId = 0
  private connectionId = 0

  /**
   * @param options gateway options
   */
  constructor(options: GatewayOptions) {
    this.options = { port: 0, log: () => {}, idle: 120_000, ...options }
    this.server = createServer((socket) => this.accept(socket))
  }

  /**
   * start listening on loopback
   *
   * @returns {Promise<number>} port
   */
  listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject)
      this.server.listen(this.options.port, "127.0.0.1", () => {
        this.server.off("error", reject)
        resolve((this.server.address() as AddressInfo).port)
      })
    })
  }

  /**
   * stop listening and drop every connection
   *
   * @returns {Promise<void>} resolves once closed
   */
  close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()

    return new Promise((resolve) => this.server.close(() => resolve()))
  }

  /**
   * serve one connection, a message at a time so replies keep their order
   *
   * @param socket accepted socket
   */
  private accept(socket: Socket) {
    const connectionId = ++this.connectionId
    const reader = new MessageReader()
    let queue = Promise.resolve()

    this.sockets.add(socket)
    socket.setNoDelay(true)
    socket.setTimeout(this.options.idle, () => socket.destroy())
    socket.on("close", () => this.sockets.delete(socket))
    socket.on("error", () => socket.destroy())

    socket.on("data", (chunk: Buffer) => {
      let messages: Uint8Array[]

      try {
        messages = reader.push(chunk)
      } catch (error) {
        this.drop(socket, error)
        return
      }

      // a client sending more than any message holds without finishing one is not a driver
      if (reader.pending > MAX_MESSAGE_SIZE) return this.drop(socket, new Error("message too large"))

      for (const bytes of messages) {
        queue = queue
          .then(async () => {
            if (socket.destroyed) return

            const reply = await this.handle(decode(bytes), connectionId)
            if (reply) socket.write(reply)
          })
          .catch((error) => this.drop(socket, error))
      }
    })
  }

  /**
   * close a connection that sent something the gateway cannot follow
   *
   * @param socket socket
   * @param error why
   */
  private drop(socket: Socket, error: unknown) {
    this.options.log(`bridge: dropping connection: ${error instanceof Error ? error.message : error}`)
    socket.destroy()
  }

  /**
   * answer one message
   *
   * @param packet decoded message
   * @param connectionId connection it came over
   *
   * @throws when the message is not one a driver sends a server
   * @returns {Promise<Uint8Array | null>} reply, null when none is expected
   */
  private async handle({ header, message }: Packet, connectionId: number): Promise<Uint8Array | null> {
    const id = ++this.requestId

    switch (message.op) {
      // drivers only use the legacy opcode for their first hello
      case "query": {
        const name = Object.keys(message.query)[0] ?? ""
        const isHello = message.collection.endsWith(".$cmd") && /^(hello|ismaster)$/i.test(name)

        return legacyReply(
          id,
          header.requestId,
          isHello
            ? this.hello(name, connectionId)
            : failure("UnsupportedOpQueryCommand", `${name} is not supported over legacy opcodes`)
        )
      }

      case "msg": {
        const reply = await this.command(command(message), connectionId)

        // fire and forget writes expect no answer
        if (message.flags & MSG_FLAGS.moreToCome) return null

        return msgReply(id, header.requestId, reply)
      }

      default:
        throw new Error(`unexpected opcode ${header.opCode}`)
    }
  }

  /**
   * run a command
   *
   * @param body command, with document sequences folded in
   * @param connectionId connection it came over
   *
   * @returns {Promise<Document>} reply
   */
  private async command(body: Document, connectionId: number): Promise<Document> {
    const name = Object.keys(body)[0] ?? ""

    switch (name) {
      case "hello":
      case "isMaster":
      case "ismaster":
        return this.hello(name, connectionId)

      case "ping":
      case "endSessions":
        return { ok: 1 }

      case "buildInfo":
      case "buildinfo":
        return { version: "8.0.0", versionArray: [8, 0, 0, 0], maxBsonObjectSize: MAX_BSON_SIZE, ok: 1 }

      case "saslStart":
      case "saslContinue":
      case "authenticate":
        return failure(
          "AuthenticationFailed",
          "the takaweb bridge takes no credentials, remove them from the uri"
        )

      case "insert":
        return this.insert(body)

      default:
        return failure("CommandNotFound", `${name} is not supported by the takaweb bridge`)
    }
  }

  /**
   * forward an insert, only into the logs collection
   *
   * @param body insert command
   *
   * @returns {Promise<Document>} reply
   */
  private async insert(body: Document): Promise<Document> {
    if (body.$db !== DATABASE || body.insert !== COLLECTION) {
      return failure("Unauthorized", `the takaweb bridge only takes inserts into ${DATABASE}.${COLLECTION}`)
    }

    const documents: unknown = body.documents
    if (!Array.isArray(documents) || !documents.length) return failure("BadValue", "insert needs documents")
    if (documents.length > MAX_BATCH)
      return failure("BadValue", `insert takes at most ${MAX_BATCH} documents`)

    let forwarded: Forwarded

    try {
      forwarded = await this.options.forward(documents)
    } catch (error) {
      forwarded = {
        ok: false,
        code: "HostUnreachable",
        reason: error instanceof Error ? error.message : String(error),
      }
    }

    // an error keeps the whole batch in taka-upload's queue for the next run
    if (!forwarded.ok) {
      this.options.log(`bridge: upload kept for later: ${forwarded.reason}`)
      return failure(forwarded.code, forwarded.reason)
    }

    return { n: forwarded.stored, ok: 1 }
  }

  /**
   * the handshake reply
   *
   * @param name command it answers, isMaster gets the legacy field name
   * @param connectionId connection it came over
   *
   * @returns {Document} reply
   */
  private hello(name: string, connectionId: number): Document {
    return {
      helloOk: true,
      [name === "hello" ? "isWritablePrimary" : "ismaster"]: true,
      maxBsonObjectSize: MAX_BSON_SIZE,
      maxMessageSizeBytes: MAX_MESSAGE_SIZE,
      maxWriteBatchSize: MAX_BATCH,
      localTime: new Date(),
      logicalSessionTimeoutMinutes: 30,
      connectionId,
      minWireVersion: 0,
      maxWireVersion: WIRE_VERSION,
      readOnly: false,
      ok: 1,
    }
  }
}
