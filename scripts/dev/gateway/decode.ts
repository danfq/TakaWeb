import { BSON, type Document } from "mongodb"
import { crc32c } from "./crc32c"

/**
 * message header size
 *
 * every message starts with a 16-byte header of four little endian int32s
 */
export const HEADER_SIZE = 16

/**
 * largest message a server accepts, anything bigger is a broken or hostile stream
 */
export const MAX_MESSAGE_SIZE = 48_000_000

/**
 * message header
 */
export type Header = {
  /**
   * entire message, header included
   */
  length: number
  requestId: number

  /**
   * requestId of the message this answers, 0 for requests
   */
  responseTo: number

  /**
   * any opcode, only the ones in `OP` are decoded
   */
  opCode: number
}

/**
 * `op_msg` flag bits
 */
export const MSG_FLAGS = {
  checksumPresent: 1 << 0,
  moreToCome: 1 << 1,
  exhaustAllowed: 1 << 16,
} as const

/**
 * opcodes worth decoding, anything else is kept raw
 */
export const OP = {
  /**
   * legacy reply, the answer to a legacy query
   */
  reply: 1,

  /**
   * legacy query, drivers still open with it for the first hello
   */
  query: 2004,

  /**
   * only shows up if compression was negotiated, which `taka-upload` never asks for
   */
  compressed: 2012,

  /**
   * everything after the handshake
   */
  msg: 2013,
} as const

export type OpCode = (typeof OP)[keyof typeof OP]

/**
 * an `op_msg` section, `kind 0` is the command itself, `kind 1` is a document sequence (e.g `insert`'s documents)
 */
export type Section = { kind: 0; body: Document } | { kind: 1; identifier: string; documents: Document[] }

/**
 * decoded message body
 */
export type Message =
  | {
      op: "query"
      flags: number
      collection: string
      skip: number
      limit: number
      query: Document
      fields?: Document
    }
  | { op: "reply"; flags: number; cursorId: bigint; startingFrom: number; documents: Document[] }
  | { op: "msg"; flags: number; sections: Section[]; checksum?: number }
  | { op: "unknown"; body: Uint8Array }

/**
 * a whole message
 */
export type Packet = { header: Header; message: Message }

/**
 * a malformed message, the connection it came from can no longer be trusted
 */
export class WireError extends Error {
  override name = "WireError"
}

/**
 * little endian reader over one message, failing instead of reading past the end
 */
class Cursor {
  private readonly view: DataView
  offset: number

  /**
   * @param bytes message bytes
   * @param offset where reading starts
   * @param end where reading stops
   */
  constructor(
    private readonly bytes: Uint8Array,
    offset: number,
    readonly end: number
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.offset = offset
  }

  /**
   * make sure the next bytes are there
   *
   * @param size bytes about to be read
   *
   * @throws {WireError} when the message ends first
   */
  private need(size: number) {
    if (this.offset + size > this.end) throw new WireError("message ends early")
  }

  /**
   * @returns {number} signed int32
   */
  int32(): number {
    this.need(4)
    const value = this.view.getInt32(this.offset, true)
    this.offset += 4

    return value
  }

  /**
   * @returns {number} unsigned int32
   */
  uint32(): number {
    this.need(4)
    const value = this.view.getUint32(this.offset, true)
    this.offset += 4

    return value
  }

  /**
   * @returns {bigint} signed int64
   */
  int64(): bigint {
    this.need(8)
    const value = this.view.getBigInt64(this.offset, true)
    this.offset += 8

    return value
  }

  /**
   * @returns {number} byte
   */
  uint8(): number {
    this.need(1)

    return this.bytes[this.offset++]!
  }

  /**
   * read a null terminated utf-8 string
   *
   * @returns {string} string
   */
  cstring(): string {
    const end = this.bytes.indexOf(0, this.offset)
    if (end === -1 || end >= this.end) throw new WireError("unterminated string")

    const value = new TextDecoder("utf-8", { fatal: true }).decode(this.bytes.subarray(this.offset, end))
    this.offset = end + 1

    return value
  }

  /**
   * read a bson document
   *
   * @param options bson options
   *
   * @returns {Document} document
   */
  document(options?: BSON.DeserializeOptions): Document {
    this.need(4)
    const size = this.view.getInt32(this.offset, true)
    if (size < 5) throw new WireError("invalid document size")
    this.need(size)

    let document: Document

    try {
      document = BSON.deserialize(this.bytes.subarray(this.offset, this.offset + size), options)
    } catch (error) {
      throw new WireError(`invalid document: ${error instanceof Error ? error.message : error}`)
    }

    this.offset += size

    return document
  }

  /**
   * @returns {boolean} whether anything is left
   */
  get more(): boolean {
    return this.offset < this.end
  }
}

/**
 * read a message header
 *
 * @param bytes at least the header
 *
 * @throws {WireError} when the length is impossible
 * @returns {Header} header
 */
export function readHeader(bytes: Uint8Array): Header {
  const cursor = new Cursor(bytes, 0, Math.min(bytes.length, HEADER_SIZE))
  const header = {
    length: cursor.int32(),
    requestId: cursor.int32(),
    responseTo: cursor.int32(),
    opCode: cursor.int32(),
  }

  if (header.length < HEADER_SIZE || header.length > MAX_MESSAGE_SIZE) {
    throw new WireError(`invalid message length ${header.length}`)
  }

  return header
}

/**
 * decode one whole message
 *
 * @param bytes exactly one message
 * @param options bson options, e.g `promoteValues: false` to keep the exact number types
 *
 * @throws {WireError} when the message is malformed
 * @returns {Packet} header and body
 */
export function decode(bytes: Uint8Array, options?: BSON.DeserializeOptions): Packet {
  const header = readHeader(bytes)
  if (header.length !== bytes.length) throw new WireError("message length does not match its header")

  const cursor = new Cursor(bytes, HEADER_SIZE, bytes.length)

  switch (header.opCode) {
    case OP.query: {
      const flags = cursor.int32()
      const collection = cursor.cstring()
      const skip = cursor.int32()
      const limit = cursor.int32()
      const query = cursor.document(options)
      const fields = cursor.more ? cursor.document(options) : undefined
      if (cursor.more) throw new WireError("trailing bytes after query")

      return {
        header,
        message: { op: "query", flags, collection, skip, limit, query, ...(fields && { fields }) },
      }
    }

    case OP.reply: {
      const flags = cursor.int32()
      const cursorId = cursor.int64()
      const startingFrom = cursor.int32()
      const count = cursor.int32()
      const documents: Document[] = []

      for (let index = 0; index < count; index++) documents.push(cursor.document(options))
      if (cursor.more) throw new WireError("trailing bytes after reply")

      return { header, message: { op: "reply", flags, cursorId, startingFrom, documents } }
    }

    case OP.msg: {
      const flags = cursor.uint32()
      const checksummed = (flags & MSG_FLAGS.checksumPresent) !== 0
      const sections: Section[] = []

      // the checksum covers everything before it, header included, so check it before trusting the rest
      const end = checksummed ? bytes.length - 4 : bytes.length
      const checksum = checksummed ? new Cursor(bytes, end, bytes.length).uint32() : undefined
      if (checksum !== undefined && crc32c(bytes.subarray(0, end)) !== checksum) {
        throw new WireError("checksum mismatch")
      }

      const body = new Cursor(bytes, cursor.offset, end)

      while (body.more) {
        const kind = body.uint8()

        if (kind === 0) {
          sections.push({ kind: 0, body: body.document(options) })
        } else if (kind === 1) {
          const start = body.offset
          const size = body.int32()
          const sequence = new Cursor(bytes, body.offset, start + size)
          if (size < 5 || sequence.end > end) throw new WireError("invalid document sequence size")

          const identifier = sequence.cstring()
          const documents: Document[] = []
          while (sequence.more) documents.push(sequence.document(options))

          sections.push({ kind: 1, identifier, documents })
          body.offset = sequence.end
        } else {
          throw new WireError(`unknown section kind ${kind}`)
        }
      }

      if (sections.filter((section) => section.kind === 0).length !== 1) {
        throw new WireError("op_msg needs exactly one body section")
      }

      return { header, message: { op: "msg", flags, sections, ...(checksum !== undefined && { checksum }) } }
    }

    default:
      return { header, message: { op: "unknown", body: bytes.slice(HEADER_SIZE) } }
  }
}

/**
 * the command document of an `op_msg`, with its document sequences folded in like drivers see them
 *
 * @param message `op_msg`
 *
 * @returns {Document} command
 */
export function command(message: Extract<Message, { op: "msg" }>): Document {
  const command: Document = {}

  for (const section of message.sections) {
    if (section.kind === 0) Object.assign(command, section.body)
  }

  for (const section of message.sections) {
    if (section.kind === 1) command[section.identifier] = section.documents
  }

  return command
}

/**
 * splits a byte stream into whole messages, however it was chunked
 */
export class MessageReader {
  private chunks: Uint8Array[] = []
  private buffered = 0

  /**
   * add bytes read from a socket
   *
   * @param chunk bytes
   *
   * @throws {WireError} when a header announces an impossible length
   * @returns {Uint8Array[]} every message completed by this chunk
   */
  push(chunk: Uint8Array): Uint8Array[] {
    this.chunks.push(chunk)
    this.buffered += chunk.length

    const messages: Uint8Array[] = []

    while (this.buffered >= HEADER_SIZE) {
      const head = this.peek(HEADER_SIZE)
      const { length } = readHeader(head)
      if (this.buffered < length) break

      messages.push(this.take(length))
    }

    return messages
  }

  /**
   * @returns {number} bytes of an unfinished message
   */
  get pending(): number {
    return this.buffered
  }

  /**
   * join the buffered chunks, so the first one holds at least `size` bytes
   *
   * @param size bytes needed up front
   *
   * @returns {Uint8Array} first chunk
   */
  private peek(size: number): Uint8Array {
    if (this.chunks[0]!.length < size) this.chunks = [Buffer.concat(this.chunks)]

    return this.chunks[0]!
  }

  /**
   * remove bytes from the front
   *
   * @param size bytes
   *
   * @returns {Uint8Array} removed bytes
   */
  private take(size: number): Uint8Array {
    const first = this.peek(size)

    // a plain copy, sockets hand over buffers that may share memory with later reads
    const taken = new Uint8Array(first.subarray(0, size))

    if (first.length === size) this.chunks.shift()
    else this.chunks[0] = first.subarray(size)

    this.buffered -= size

    return taken
  }
}
