import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { crc32c } from "../../scripts/dev/gateway/crc32c"
import {
  HEADER_SIZE,
  MSG_FLAGS,
  MessageReader,
  OP,
  WireError,
  command,
  decode,
  type Message,
} from "../../scripts/dev/gateway/decode"
import { encode, legacyReply, msgReply } from "../../scripts/dev/gateway/encode"
import { random } from "../helpers/entries"

type Fixture = {
  scenario: string
  runs: { messages: { connection: number; from: "client" | "server"; summary: string; data: string }[] }[]
}

const DIR = join(import.meta.dirname, "..", "fixtures", "wire")

const FIXTURES: Fixture[] = readdirSync(DIR)
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(join(DIR, name), "utf8")))

/**
 * every recorded message, labelled for test names
 */
const MESSAGES = FIXTURES.flatMap((fixture) =>
  fixture.runs.flatMap((run, index) =>
    run.messages.map((message) => ({
      label: `${fixture.scenario} run ${index} ${message.from} ${message.summary}`,
      // one direction of one connection, the byte stream a socket saw
      stream: `${fixture.scenario} ${index} ${message.connection} ${message.from}`,
      bytes: new Uint8Array(Buffer.from(message.data, "base64")),
    }))
  )
)

/**
 * a hand made `op_msg`
 *
 * @param flags flag bits
 *
 * @returns {Uint8Array} message bytes
 */
const sample = (flags = 0): Uint8Array =>
  encode(
    { requestId: 7, responseTo: 0 },
    {
      op: "msg",
      flags,
      sections: [
        { kind: 0, body: { insert: "logs", $db: "takatime" } },
        { kind: 1, identifier: "documents", documents: [{ a: 1 }, { b: "two" }] },
      ],
    }
  )

/**
 * a copy of some bytes with an int32 changed
 *
 * @param bytes original
 * @param offset where the int32 sits
 * @param value new value
 *
 * @returns {Uint8Array} copy
 */
function withInt32(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = bytes.slice()
  new DataView(copy.buffer).setInt32(offset, value, true)

  return copy
}

describe("wire fixtures", () => {
  test("cover what the gateway has to handle", () => {
    const labels = MESSAGES.map((message) => message.label).join("\n")

    expect(labels).toContain("client query admin.$cmd isMaster")
    expect(labels).toContain("client msg hello admin")
    expect(labels).toContain("client msg insert takatime.logs documents[50]")
    expect(labels).toContain("server msg error Unauthorized")
  })

  test.each(MESSAGES)("$label decodes and encodes back to the same bytes", ({ bytes }) => {
    // wrapper types keep int32, int64 and double apart, so nothing changes on the way back
    const { header, message } = decode(bytes, { promoteValues: false })

    expect(header.length).toBe(bytes.length)
    expect(encode(header, message, header.opCode)).toEqual(bytes)
  })

  test("inserts carry every log field taka-upload writes", () => {
    const inserts = MESSAGES.filter((message) => message.label.includes("client msg insert"))

    for (const { bytes } of inserts) {
      const { message } = decode(bytes)
      if (message.op !== "msg") throw new Error("expected op_msg")

      const body = command(message)
      expect(body.$db).toBe("takatime")
      expect(body.insert).toBe("logs")

      for (const document of body.documents) {
        expect(Object.keys(document).sort()).toEqual(
          [
            "_id",
            "date",
            "duration",
            "editor",
            "gitBranch",
            "language",
            "name",
            "os",
            "project",
            "timestamp",
          ].sort()
        )
      }
    }
  })
})

describe("message reader", () => {
  test("splits a stream into the recorded messages however it is chunked", () => {
    const streams = new Map<string, Uint8Array[]>()

    for (const message of MESSAGES) {
      const stream = streams.get(message.stream) ?? []
      stream.push(message.bytes)
      streams.set(message.stream, stream)
    }

    for (let seed = 1; seed <= 10; seed++) {
      const next = random(seed)

      for (const messages of streams.values()) {
        const joined = Buffer.concat(messages)
        const reader = new MessageReader()
        const read: Uint8Array[] = []

        for (let index = 0; index < joined.length;) {
          const size = 1 + Math.floor(next() * 300)
          read.push(...reader.push(joined.subarray(index, index + size)))
          index += size
        }

        expect(read.map((bytes) => Buffer.from(bytes))).toEqual(messages.map((bytes) => Buffer.from(bytes)))
        expect(reader.pending).toBe(0)
      }
    }
  })

  test("keeps an unfinished message for later", () => {
    const bytes = sample()
    const reader = new MessageReader()

    expect(reader.push(bytes.subarray(0, 10))).toEqual([])
    expect(reader.push(bytes.subarray(10, bytes.length - 1))).toEqual([])
    expect(reader.pending).toBe(bytes.length - 1)
    expect(reader.push(bytes.subarray(bytes.length - 1))).toEqual([bytes])
  })

  test.each([0, 8, 48_000_001])("refuses a header announcing %i bytes", (length) => {
    const reader = new MessageReader()

    expect(() => reader.push(withInt32(sample(), 0, length))).toThrow(WireError)
  })
})

describe("decode", () => {
  test("folds document sequences into the command", () => {
    const { message } = decode(sample())
    if (message.op !== "msg") throw new Error("expected op_msg")

    expect(command(message)).toEqual({ insert: "logs", $db: "takatime", documents: [{ a: 1 }, { b: "two" }] })
  })

  test("keeps unknown opcodes raw", () => {
    const bytes = encode(
      { requestId: 1, responseTo: 0 },
      { op: "unknown", body: new Uint8Array([1, 2, 3]) },
      2012
    )

    expect(decode(bytes)).toEqual({
      header: { length: HEADER_SIZE + 3, requestId: 1, responseTo: 0, opCode: OP.compressed },
      message: { op: "unknown", body: new Uint8Array([1, 2, 3]) },
    })
  })

  test("checks checksums", () => {
    const bytes = sample(MSG_FLAGS.checksumPresent)
    const { message } = decode(bytes)

    expect(message).toMatchObject({ op: "msg", checksum: crc32c(bytes.subarray(0, bytes.length - 4)) })

    const tampered = bytes.slice()
    tampered[bytes.length - 6]! ^= 1

    expect(() => decode(tampered)).toThrow("checksum mismatch")
  })

  // sample() is the header, flag bits, the body section, then the document sequence section
  const BODY = HEADER_SIZE + 5
  const SEQUENCE = (bytes: Uint8Array) => BODY + new DataView(bytes.buffer).getInt32(BODY, true) + 1

  test.each<[string, (bytes: Uint8Array) => Uint8Array]>([
    ["a message cut short", (bytes) => bytes.subarray(0, bytes.length - 1)],
    ["a length that does not match", (bytes) => withInt32(bytes, 0, bytes.length + 1)],
    ["an unknown section kind", (bytes) => Object.assign(bytes.slice(), { [BODY - 1]: 9 })],
    ["a document size past the end", (bytes) => withInt32(bytes, BODY, 10_000)],
    ["a document sequence past the end", (bytes) => withInt32(bytes, SEQUENCE(bytes), 10_000)],
  ])("refuses %s", (_, mangle) => {
    expect(() => decode(mangle(sample()))).toThrow(WireError)
  })

  test("refuses an op_msg without a body section", () => {
    const bytes = encode(
      { requestId: 1, responseTo: 0 },
      { op: "msg", flags: 0, sections: [{ kind: 1, identifier: "documents", documents: [] }] }
    )

    expect(() => decode(bytes)).toThrow("exactly one body section")
  })
})

describe("encode", () => {
  test("replies decode back to what was sent", () => {
    const body = { ok: 1, n: 2 }

    expect(decode(msgReply(5, 4, body))).toEqual<{ header: unknown; message: Message }>({
      header: { length: expect.any(Number), requestId: 5, responseTo: 4, opCode: OP.msg },
      message: { op: "msg", flags: 0, sections: [{ kind: 0, body }] },
    })

    expect(decode(legacyReply(3, 2, body))).toEqual<{ header: unknown; message: Message }>({
      header: { length: expect.any(Number), requestId: 3, responseTo: 2, opCode: OP.reply },
      message: { op: "reply", flags: 0, cursorId: 0n, startingFrom: 0, documents: [body] },
    })
  })

  test("crc-32c matches the standard check value", () => {
    expect(crc32c(new TextEncoder().encode("123456789"))).toBe(0xe3069283)
  })
})
