import { BSON, type Document } from "mongodb"
import { crc32c } from "./crc32c"
import { MSG_FLAGS, OP, type Message } from "./decode"

/**
 * what a message needs besides its body, the length is worked out
 */
export type Ids = { requestId: number; responseTo: number }

/**
 * little endian writer that grows as needed
 */
class Writer {
  private bytes = new Uint8Array(256)
  private view = new DataView(this.bytes.buffer)
  length = 0

  /**
   * make room for more bytes
   *
   * @param size bytes about to be written
   */
  private grow(size: number) {
    if (this.length + size <= this.bytes.length) return

    const bytes = new Uint8Array(Math.max(this.bytes.length * 2, this.length + size))
    bytes.set(this.bytes.subarray(0, this.length))
    this.bytes = bytes
    this.view = new DataView(bytes.buffer)
  }

  /**
   * @param value signed int32
   */
  int32(value: number) {
    this.grow(4)
    this.view.setInt32(this.length, value, true)
    this.length += 4
  }

  /**
   * @param value unsigned int32
   */
  uint32(value: number) {
    this.grow(4)
    this.view.setUint32(this.length, value, true)
    this.length += 4
  }

  /**
   * @param value signed int64
   */
  int64(value: bigint) {
    this.grow(8)
    this.view.setBigInt64(this.length, value, true)
    this.length += 8
  }

  /**
   * @param value byte
   */
  uint8(value: number) {
    this.grow(1)
    this.bytes[this.length++] = value
  }

  /**
   * @param value raw bytes
   */
  raw(value: Uint8Array) {
    this.grow(value.length)
    this.bytes.set(value, this.length)
    this.length += value.length
  }

  /**
   * @param value string, written null terminated
   */
  cstring(value: string) {
    if (value.includes("\0")) throw new Error("strings cannot contain null bytes")

    this.raw(new TextEncoder().encode(value))
    this.uint8(0)
  }

  /**
   * @param value document
   */
  document(value: Document) {
    this.raw(BSON.serialize(value))
  }

  /**
   * overwrite an int32 written earlier
   *
   * @param offset where it sits
   * @param value signed int32
   */
  patch(offset: number, value: number) {
    this.view.setInt32(offset, value, true)
  }

  /**
   * @returns {Uint8Array} bytes written so far
   */
  done(): Uint8Array {
    return this.bytes.slice(0, this.length)
  }
}

/**
 * opcode for a message body
 *
 * @param message body
 *
 * @returns {number} opcode
 */
function opCode(message: Exclude<Message, { op: "unknown" }>): number {
  return OP[message.op]
}

/**
 * encode one message
 *
 * an `op_msg` gets a checksum when its flags ask for one, whatever `checksum` holds
 *
 * @param ids request and response ids
 * @param message body
 * @param code opcode, only for raw bodies
 *
 * @returns {Uint8Array} message bytes
 */
export function encode(ids: Ids, message: Message, code?: number): Uint8Array {
  const writer = new Writer()

  if (message.op === "unknown" && code === undefined) throw new Error("raw bodies need their opcode")

  // length goes in once the body is written
  writer.int32(0)
  writer.int32(ids.requestId)
  writer.int32(ids.responseTo)
  writer.int32(message.op === "unknown" ? code! : opCode(message))

  switch (message.op) {
    case "query":
      writer.int32(message.flags)
      writer.cstring(message.collection)
      writer.int32(message.skip)
      writer.int32(message.limit)
      writer.document(message.query)
      if (message.fields) writer.document(message.fields)
      break

    case "reply":
      writer.int32(message.flags)
      writer.int64(message.cursorId)
      writer.int32(message.startingFrom)
      writer.int32(message.documents.length)
      for (const document of message.documents) writer.document(document)
      break

    case "msg":
      writer.uint32(message.flags)

      for (const section of message.sections) {
        writer.uint8(section.kind)

        if (section.kind === 0) {
          writer.document(section.body)
          continue
        }

        const start = writer.length
        writer.int32(0)
        writer.cstring(section.identifier)
        for (const document of section.documents) writer.document(document)
        writer.patch(start, writer.length - start)
      }

      break

    case "unknown":
      writer.raw(message.body)
      break
  }

  const checksummed = message.op === "msg" && (message.flags & MSG_FLAGS.checksumPresent) !== 0

  writer.patch(0, writer.length + (checksummed ? 4 : 0))
  if (checksummed) writer.uint32(crc32c(writer.done()))

  return writer.done()
}

/**
 * an `op_msg` answering a request with a single body
 *
 * @param requestId id of this message
 * @param responseTo id of the request it answers
 * @param body reply document
 *
 * @returns {Uint8Array} message bytes
 */
export const msgReply = (requestId: number, responseTo: number, body: Document): Uint8Array =>
  encode({ requestId, responseTo }, { op: "msg", flags: 0, sections: [{ kind: 0, body }] })

/**
 * an `op_reply` answering a legacy query, only ever the first hello
 *
 * @param requestId id of this message
 * @param responseTo id of the query it answers
 * @param body reply document
 *
 * @returns {Uint8Array} message bytes
 */
export const legacyReply = (requestId: number, responseTo: number, body: Document): Uint8Array =>
  encode(
    { requestId, responseTo },
    { op: "reply", flags: 0, cursorId: 0n, startingFrom: 0, documents: [body] }
  )
