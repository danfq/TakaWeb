import { Double, type Document } from "mongodb"
import { z } from "astro/zod"

/**
 * logs sent through the bridge, checked and deduplicated before they reach mongo
 */

/**
 * longest value per field, generous for real paths and names
 */
export const INGEST_LIMITS = {
  name: 4096,
  project: 512,
  language: 256,
  gitBranch: 512,
  editor: 256,
  os: 64,
} as const

/**
 * most logs per request, taka-upload sends at most 50
 */
export const INGEST_BATCH = 1000

/**
 * longest a single log can be, in seconds, editors upload every minute or so
 */
export const MAX_LOG_SECONDS = 60 * 60

const DAY = 24 * 60 * 60 * 1000

/**
 * oldest log taken, a device offline for longer has bigger problems
 */
export const MAX_AGE = 366 * DAY

/**
 * how far ahead a log may be, for clocks running fast
 */
export const MAX_SKEW = DAY

/**
 * a log as taka-upload writes it, other fields are dropped
 *
 * @param now current instant, bounds the timestamp
 *
 * @returns schema
 */
const logSchema = (now: number) =>
  z.object({
    name: z.string().min(1).max(INGEST_LIMITS.name),
    project: z.string().max(INGEST_LIMITS.project),
    timestamp: z
      .date()
      .refine((date) => date.getTime() >= now - MAX_AGE && date.getTime() <= now + MAX_SKEW, "out of range"),
    duration: z.number().positive().max(MAX_LOG_SECONDS),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    language: z.string().max(INGEST_LIMITS.language),
    os: z.string().max(INGEST_LIMITS.os),
    gitBranch: z.string().max(INGEST_LIMITS.gitBranch),
    editor: z.string().max(INGEST_LIMITS.editor),
  })

export type Log = z.infer<ReturnType<typeof logSchema>>

/**
 * what became of a batch, every log lands in one of the counts
 */
export type IngestResult = {
  // newly stored
  stored: number
  // stored before, by an earlier attempt of the same upload
  duplicates: number
  // invalid, dropped for good so they never block the client's queue
  rejected: number
}

/**
 * what ingest needs from the logs collection, so tests can stand in for mongo
 */
export type LogStore = {
  find(filter: Document, options: { projection: Document }): { toArray(): Promise<Document[]> }
  insertMany(documents: Document[], options: { ordered: false }): Promise<unknown>
}

/**
 * what makes two logs the same upload, a retry gets a new _id but keeps all of these
 *
 * @param log log
 *
 * @returns {string} key
 */
const keyOf = (log: Pick<Log, "timestamp" | "name" | "project" | "duration" | "editor" | "os">): string =>
  [log.timestamp.getTime(), log.name, log.project, Number(log.duration), log.editor, log.os].join("\0")

// one batch at a time, so a batch sent twice at once cannot slip past the duplicate check
let queue: Promise<unknown> = Promise.resolve()

/**
 * store a batch of logs, skipping invalid ones and ones already stored
 *
 * @param store logs collection, as a user that may find and insert
 * @param input logs as sent
 * @param now current instant
 *
 * @throws when mongo fails, nothing is stored then and the client sends the batch again
 * @returns {Promise<IngestResult>} counts
 */
export function ingest(store: LogStore, input: readonly unknown[], now = Date.now()): Promise<IngestResult> {
  const run = queue.then(() => ingestNow(store, input, now))
  queue = run.catch(() => {})

  return run
}

/**
 * store a batch right away, see ingest
 *
 * @param store logs collection
 * @param input logs as sent
 * @param now current instant
 *
 * @returns {Promise<IngestResult>} counts
 */
async function ingestNow(store: LogStore, input: readonly unknown[], now: number): Promise<IngestResult> {
  const schema = logSchema(now)
  const fresh = new Map<string, Log>()
  let rejected = 0
  let duplicates = 0

  for (const item of input) {
    const parsed = schema.safeParse(item)

    if (!parsed.success) {
      rejected++
      continue
    }

    const key = keyOf(parsed.data)

    if (fresh.has(key)) duplicates++
    else fresh.set(key, parsed.data)
  }

  if (!fresh.size) return { stored: 0, duplicates, rejected }

  const timestamps = [...new Set([...fresh.values()].map((log) => log.timestamp.getTime()))].map(
    (time) => new Date(time)
  )

  const existing = await store
    .find(
      { timestamp: { $in: timestamps } },
      { projection: { _id: 0, timestamp: 1, name: 1, project: 1, duration: 1, editor: 1, os: 1 } }
    )
    .toArray()

  for (const document of existing) {
    if (!(document.timestamp instanceof Date)) continue

    const key = keyOf(document as Log)
    if (fresh.delete(key)) duplicates++
  }

  if (fresh.size) {
    // taka-upload stores durations as doubles, kept the same so every log looks alike
    const documents = [...fresh.values()].map((log) => ({ ...log, duration: new Double(log.duration) }))

    await store.insertMany(documents, { ordered: false })
  }

  return { stored: fresh.size, duplicates, rejected }
}
