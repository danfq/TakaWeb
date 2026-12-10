import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { MongoClient, MongoServerError, type Document } from "mongodb"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { MessageReader, OP, decode } from "../../scripts/dev/gateway/decode"
import { encode } from "../../scripts/dev/gateway/encode"
import { Gateway, type Forwarded } from "../../scripts/dev/gateway/gateway"
import { findTakaUpload, runUpload } from "../../scripts/wire/taka-upload"

/**
 * what the gateway forwards, and what it gets back
 */
let forwarded: Document[][] = []
let answer: () => Promise<Forwarded> = async () => ({ ok: true, stored: forwarded.at(-1)!.length })

const gateway = new Gateway({
  forward: (documents) => {
    forwarded.push(documents)
    return answer()
  },
})

let port = 0
const clients: MongoClient[] = []

beforeAll(async () => {
  port = await gateway.listen()
})

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
  forwarded = []
  answer = async () => ({ ok: true, stored: forwarded.at(-1)!.length })
})

afterAll(() => gateway.close())

/**
 * a driver connected to the gateway
 *
 * @param credentials user and password to put in the uri
 *
 * @returns {MongoClient} client
 */
function client(credentials = ""): MongoClient {
  const mongo = new MongoClient(`mongodb://${credentials}127.0.0.1:${port}/?directConnection=true`, {
    serverSelectionTimeoutMS: 2000,
  })

  clients.push(mongo)

  return mongo
}

/**
 * send raw bytes and collect replies until the gateway answers or hangs up
 *
 * @param bytes what to send
 * @param replies replies to wait for
 *
 * @returns {Promise<{ replies: Uint8Array[]; closed: boolean }>} what came back
 */
function raw(bytes: Uint8Array, replies = 1): Promise<{ replies: Uint8Array[]; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1")
    const reader = new MessageReader()
    const received: Uint8Array[] = []

    socket.on("data", (chunk: Buffer) => {
      received.push(...reader.push(chunk))
      if (received.length >= replies) {
        socket.destroy()
        resolve({ replies: received, closed: false })
      }
    })

    socket.on("close", () => resolve({ replies: received, closed: true }))
    socket.on("error", () => {})
    socket.write(bytes)
  })
}

const LOG = {
  name: "/work/wire/src/index.ts",
  project: "wire",
  timestamp: new Date("2026-12-10T12:00:00Z"),
  duration: 30,
  date: "2026-12-10",
  language: "TypeScript",
  os: "darwin",
  gitBranch: "main",
  editor: "Zed",
}

describe("gateway with the node driver", () => {
  test("forwards inserts into takatime.logs", async () => {
    const result = await client()
      .db("takatime")
      .collection("logs")
      .insertMany([{ ...LOG }, { ...LOG, duration: 12 }])

    expect(result.insertedCount).toBe(2)
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0]!.map(({ _id, ...log }) => log)).toEqual([LOG, { ...LOG, duration: 12 }])
  })

  test("answers ping and buildInfo", async () => {
    const admin = client().db("admin")

    await expect(admin.command({ ping: 1 })).resolves.toMatchObject({ ok: 1 })
    await expect(admin.command({ buildInfo: 1 })).resolves.toMatchObject({ ok: 1, version: "8.0.0" })
  })

  test("refuses inserts anywhere else", async () => {
    const mongo = client()

    for (const [database, collection] of [
      ["takatime", "users"],
      ["admin", "logs"],
    ] as const) {
      await expect(
        mongo
          .db(database)
          .collection(collection)
          .insertOne({ ...LOG })
      ).rejects.toMatchObject({
        code: 13,
        codeName: "Unauthorized",
      })
    }

    expect(forwarded).toEqual([])
  })

  test("refuses every other command", async () => {
    const logs = client().db("takatime").collection("logs")

    await expect(logs.find().toArray()).rejects.toMatchObject({ codeName: "CommandNotFound" })
    await expect(logs.deleteMany({})).rejects.toMatchObject({ codeName: "CommandNotFound" })
    await expect(logs.updateMany({}, { $set: { project: "x" } })).rejects.toMatchObject({
      codeName: "CommandNotFound",
    })
  })

  test("passes on why takaweb would not take a batch", async () => {
    answer = async () => ({ ok: false, code: "Unauthorized", reason: "takaweb refused the device token" })

    const error = await client()
      .db("takatime")
      .collection("logs")
      .insertOne({ ...LOG })
      .catch((error: unknown) => error)

    expect(error).toBeInstanceOf(MongoServerError)
    expect(error).toMatchObject({ code: 13, message: "takaweb refused the device token" })
  })

  test("treats a failing forward as takaweb being unreachable", async () => {
    answer = async () => {
      throw new Error("socket hang up")
    }

    await expect(
      client()
        .db("takatime")
        .collection("logs")
        .insertOne({ ...LOG })
    ).rejects.toMatchObject({ code: 6, codeName: "HostUnreachable" })
  })

  test("refuses credentials", async () => {
    await expect(client("user:password@").connect()).rejects.toThrow(/takes no credentials/)
  })
})

describe("gateway with raw messages", () => {
  test("answers a legacy hello and refuses any other legacy query", async () => {
    const query = (body: Document) =>
      encode(
        { requestId: 9, responseTo: 0 },
        { op: "query", flags: 0, collection: "admin.$cmd", skip: 0, limit: -1, query: body }
      )

    const hello = decode((await raw(query({ isMaster: 1 }))).replies[0]!)
    expect(hello.header).toMatchObject({ responseTo: 9, opCode: OP.reply })
    expect(hello.message).toMatchObject({ op: "reply", documents: [{ ok: 1, ismaster: true }] })

    // streaming monitors only start when a server hands out a topology version
    if (hello.message.op === "reply") expect(hello.message.documents[0]).not.toHaveProperty("topologyVersion")

    const other = decode((await raw(query({ find: "logs" }))).replies[0]!)
    expect(other.message).toMatchObject({ documents: [{ ok: 0, codeName: "UnsupportedOpQueryCommand" }] })
  })

  test("hangs up on malformed messages and unknown opcodes", async () => {
    const garbage = new Uint8Array(32).fill(0xff)
    const compressed = encode(
      { requestId: 1, responseTo: 0 },
      { op: "unknown", body: new Uint8Array(8) },
      2012
    )

    for (const bytes of [garbage, compressed]) {
      await expect(raw(bytes)).resolves.toEqual({ replies: [], closed: true })
    }
  })

  test("only listens on loopback", () => {
    expect(
      (gateway as unknown as { server: { address(): { address: string } } }).server.address().address
    ).toBe("127.0.0.1")
  })
})

/**
 * the pinned binary, when it is around, `just wire-record` downloads it
 */
const binary = findTakaUpload()

describe.skipIf(!binary)("gateway with taka-upload", () => {
  const roots: string[] = []

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })

  /**
   * run taka-upload against the gateway from a fresh home
   *
   * @param home home to reuse, a fresh one by default
   *
   * @returns {Promise<{ home: string; queued: number }>} home and what is left in its queue
   */
  async function upload(home?: string): Promise<{ home: string; queued: number }> {
    if (!home) {
      const root = mkdtempSync(join(tmpdir(), "takaweb-gateway-"))
      roots.push(root)
      home = join(root, "home")
      mkdirSync(home)
    }

    const project = join(home, "..", "wire")
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, "index.ts"), "export {}\n")

    await runUpload(binary!, home, {
      uri: `mongodb://127.0.0.1:${port}/?directConnection=true`,
      file: join(project, "index.ts"),
      project: "wire",
      duration: 30,
      editor: "Zed",
    })

    const database = new DatabaseSync(join(home, ".takatime", "taka.db"))
    const { count } = database.prepare("SELECT count(*) AS count FROM offline_logs").get() as {
      count: number
    }
    database.close()

    return { home, queued: Number(count) }
  }

  test("uploads through the gateway", async () => {
    const { queued } = await upload()

    expect(queued).toBe(0)
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0]![0]).toMatchObject({
      project: "wire",
      duration: 30,
      editor: "Zed",
      language: "TypeScript",
    })
  })

  test("keeps entries queued until takaweb takes them", async () => {
    answer = async () => ({ ok: false, code: "HostUnreachable", reason: "takaweb is unreachable" })
    const { home, queued } = await upload()
    expect(queued).toBe(1)

    answer = async () => ({ ok: true, stored: forwarded.at(-1)!.length })
    expect((await upload(home)).queued).toBe(0)
    expect(forwarded.at(-1)).toHaveLength(2)
  })
})
