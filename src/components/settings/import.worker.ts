/// <reference lib="webworker" />
import { ImportFailure, sendBatch } from "@/components/settings/import-send"
import { JsonScanner } from "@/lib/json-stream"
import { ExportReader, UNKNOWN, importBatches, type Agents, type ImportHeartbeat } from "@/lib/wakatime"

/**
 * runs a wakatime import off the main thread: reads the export as a stream, then sends it in batches
 * the tab stays responsive however large the export is
 */

declare const self: DedicatedWorkerGlobalScope

export type ImportRequest = { file: File; agents: Agents }

export type ImportMessage =
  | { type: "reading"; read: number; size: number }
  | { type: "sending"; sent: number; total: number }
  | { type: "done"; added: number; skipped: number; unnamed: number; total: number }
  | { type: "failed"; message: string; added: number }

const ENDPOINT = "/api/import/wakatime"

/**
 * tell the page how it is going
 *
 * @param message progress
 */
const post = (message: ImportMessage) => self.postMessage(message)

/**
 * stream the export through the json scanner, never holding the whole file as text
 *
 * @param file export
 * @param agents looked up user agents
 *
 * @returns {Promise<ImportHeartbeat[]>} heartbeats
 */
async function read(file: File, agents: Agents): Promise<ImportHeartbeat[]> {
  const reader = new ExportReader(agents)
  const scanner = new JsonScanner(reader.visit, reader.value)
  const decoder = new TextDecoder()
  const stream = file.stream().getReader()

  let read = 0
  let reported = 0

  for (;;) {
    const { done, value } = await stream.read()

    if (done) break

    scanner.write(decoder.decode(value, { stream: true }))
    read += value.byteLength

    // a few updates per percent are plenty
    if (read - reported > file.size / 200) {
      reported = read
      post({ type: "reading", read, size: file.size })
    }
  }

  scanner.write(decoder.decode())
  scanner.end()

  return reader.finish()
}

self.onmessage = async ({ data }: MessageEvent<ImportRequest>) => {
  let added = 0

  try {
    post({ type: "reading", read: 0, size: data.file.size })

    let heartbeats: ImportHeartbeat[]

    try {
      heartbeats = await read(data.file, data.agents)
    } catch (error) {
      throw new ImportFailure(
        error instanceof SyntaxError ? "This file is not valid JSON" : (error as Error).message
      )
    }

    const total = heartbeats.length
    const unnamed = heartbeats.reduce((count, beat) => count + Number(beat.editor === UNKNOWN), 0)

    let skipped = 0
    let sent = 0

    for (const batch of importBatches(heartbeats)) {
      post({ type: "sending", sent, total })

      const result = await sendBatch<{ added: number; skipped: number }>(ENDPOINT, { heartbeats: batch })

      added += result.added
      skipped += result.skipped
      sent += batch.length
    }

    post({ type: "done", added, skipped, unnamed, total })
  } catch (error) {
    post({
      type: "failed",
      message: error instanceof ImportFailure ? error.message : "Something went wrong while importing",
      added,
    })
  }
}
