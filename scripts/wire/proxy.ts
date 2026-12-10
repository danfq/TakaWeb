import { createConnection, createServer, type AddressInfo, type Server, type Socket } from "node:net"
import { MessageReader } from "../dev/gateway/decode"

/**
 * which side sent a message
 */
export type Side = "client" | "server"

/**
 * one message as it crossed the proxy
 */
export type Recorded = {
  // connection it came over, in the order connections opened
  connection: number
  from: Side
  bytes: Uint8Array
}

/**
 * a tcp proxy in front of mongo that keeps every message going either way
 */
export class RecordingProxy {
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  private connections = 0
  private closing: Promise<void>[] = []

  /**
   * messages since the last `take`
   */
  private recorded: Recorded[] = []

  /**
   * @param upstream mongo host and port
   */
  constructor(private readonly upstream: { host: string; port: number }) {
    this.server = createServer((client) => this.accept(client))
  }

  /**
   * start listening on a free loopback port
   *
   * @returns {Promise<number>} port
   */
  listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject)
      this.server.listen(0, "127.0.0.1", () => resolve((this.server.address() as AddressInfo).port))
    })
  }

  /**
   * wait for every connection to close, then hand over what was recorded and start afresh
   *
   * @returns {Promise<Recorded[]>} messages in the order they arrived
   */
  async take(): Promise<Recorded[]> {
    await Promise.all(this.closing)
    this.closing = []

    const recorded = this.recorded
    this.recorded = []
    this.connections = 0

    return recorded
  }

  /**
   * stop listening and drop open connections
   *
   * @returns {Promise<void>} resolves once closed
   */
  close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()

    return new Promise((resolve) => this.server.close(() => resolve()))
  }

  /**
   * pipe a client to mongo, recording both directions
   *
   * @param client accepted socket
   */
  private accept(client: Socket) {
    const connection = this.connections++
    const upstream = createConnection(this.upstream)

    /**
     * forward one direction, recording whole messages as they complete
     *
     * @param from sending side
     * @param source socket read from
     * @param target socket written to
     */
    const pipe = (from: Side, source: Socket, target: Socket) => {
      const reader = new MessageReader()

      // no encoding is ever set, so chunks are always buffers
      source.on("data", (chunk: Buffer) => {
        for (const bytes of reader.push(chunk)) this.recorded.push({ connection, from, bytes })
        target.write(chunk)
      })
    }

    pipe("client", client, upstream)
    pipe("server", upstream, client)

    // either side closing or failing ends both
    for (const [socket, other] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      this.sockets.add(socket)
      socket.on("error", () => other.destroy())
      socket.on("end", () => other.end())
    }

    this.closing.push(
      Promise.all(
        [client, upstream].map(
          (socket) =>
            new Promise<void>((resolve) =>
              socket.once("close", () => {
                this.sockets.delete(socket)
                resolve()
              })
            )
        )
      ).then(() => undefined)
    )
  }
}
