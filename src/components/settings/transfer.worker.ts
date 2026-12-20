/// <reference lib="webworker" />
import { ImportFailure, sendBatch } from "@/components/settings/import-send"
import { JsonScanner } from "@/lib/json-stream"
import {
  TransferReader,
  type TransferHeartbeat,
  type TransferLog,
  type TransferSettings,
} from "@/lib/transfer"
import { UnpackError, unpack } from "@/lib/unpack"
import { IMPORT_BATCH, importBatches } from "@/lib/wakatime"

/**
 * runs a takaweb import off the main thread: unpacks the export and sends what it holds while reading it,
 * so neither the tab nor memory feel the size of the export
 */

declare const self: DedicatedWorkerGlobalScope

export type TransferRequest = { file: File }

/**
 * what an import added so far
 */
export type TransferCounts = { logs: number; heartbeats: number; skipped: number }

export type TransferMessage =
  | ({ type: "progress"; read: number; size: number } & TransferCounts)
  | ({ type: "done"; settings: TransferSettings | null; invalid: number } & TransferCounts)
  | ({ type: "failed"; message: string } & TransferCounts)

const ENDPOINT = "/api/import/takaweb"

/**
 * tell the page how it is going
 *
 * @param message progress
 */
const post = (message: TransferMessage) => self.postMessage(message)

self.onmessage = async ({ data }: MessageEvent<TransferRequest>) => {
  const counts: TransferCounts = { logs: 0, heartbeats: 0, skipped: 0 }
  const progress = { read: 0, size: data.file.size }
  const reader = new TransferReader()
  // read but not sent yet
  const pending: { logs: TransferLog[]; heartbeats: TransferHeartbeat[] } = { logs: [], heartbeats: [] }

  /**
   * send what was read, only full batches unless it is the last of it
   *
   * @param all send everything left
   */
  const flush = async (all: boolean) => {
    const taken = reader.take()
    pending.logs.push(...taken.logs)
    pending.heartbeats.push(...taken.heartbeats)

    for (const kind of ["logs", "heartbeats"] as const) {
      if (!all && pending[kind].length < IMPORT_BATCH) continue

      const batches = importBatches<unknown>(pending[kind])
      pending[kind] = []

      for (const batch of batches) {
        const result = await sendBatch<TransferCounts>(ENDPOINT, { [kind]: batch })

        counts.logs += result.logs
        counts.heartbeats += result.heartbeats
        counts.skipped += result.skipped

        post({ type: "progress", ...progress, ...counts })
      }
    }
  }

  try {
    let stream: ReadableStream<Uint8Array>

    try {
      stream = await unpack(data.file, (read, size) => {
        // a few updates per percent are plenty
        if (read - progress.read < size / 200 && read < size) return

        progress.read = read
        progress.size = size
        post({ type: "progress", ...progress, ...counts })
      })
    } catch (error) {
      throw new ImportFailure(error instanceof UnpackError ? error.message : "Could not open this file")
    }

    const scanner = new JsonScanner(reader.visit, reader.value)
    const decoder = new TextDecoder()
    const input = stream.getReader()

    /**
     * feed text to the scanner, naming what went wrong in words
     *
     * @param text json text
     * @param last whether it is the end of the file
     */
    const scan = (text: string, last = false) => {
      try {
        scanner.write(text)
        if (last) scanner.end()
      } catch (error) {
        throw new ImportFailure(
          error instanceof SyntaxError ? "This file is not valid JSON" : (error as Error).message
        )
      }
    }

    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>

      try {
        chunk = await input.read()
      } catch (error) {
        throw new ImportFailure(
          error instanceof UnpackError ? error.message : "This archive is damaged, download the export again"
        )
      }

      if (chunk.done) break

      scan(decoder.decode(chunk.value, { stream: true }))
      await flush(false)
    }

    scan(decoder.decode(), true)

    let result: ReturnType<TransferReader["finish"]>

    try {
      result = reader.finish()
    } catch (error) {
      throw new ImportFailure((error as Error).message)
    }

    await flush(true)

    post({ type: "done", ...counts, ...result })
  } catch (error) {
    post({
      type: "failed",
      message: error instanceof ImportFailure ? error.message : "Something went wrong while importing",
      ...counts,
    })
  }
}
