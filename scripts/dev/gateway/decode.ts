import { BSON, type Document } from "mongodb"

/**
 * message header size
 *
 * every message starts with a 16-byte header of four little endian int32s
 */
export const HEADER_SIZE = 16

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
  opCode: typeof OP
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
  | { op: "unknown" }
