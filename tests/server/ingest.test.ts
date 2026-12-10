import { Double, type Document } from "mongodb"
import { describe, expect, test } from "vitest"
import { MAX_AGE, MAX_LOG_SECONDS, MAX_SKEW, ingest, type LogStore } from "@/lib/server/ingest"

const NOW = Date.UTC(2026, 11, 10, 12)

const LOG = {
  name: "/work/wire/src/index.ts",
  project: "wire",
  timestamp: new Date(NOW - 60_000),
  duration: 30,
  date: "2026-12-10",
  language: "TypeScript",
  os: "darwin",
  gitBranch: "main",
  editor: "Zed",
}

/**
 * an in-memory logs collection, answering timestamp lookups like mongo would
 *
 * @param documents logs already stored
 *
 * @returns {LogStore & { documents: Document[] }} store
 */
function memory(documents: Document[] = []): LogStore & { documents: Document[] } {
  return {
    documents,
    find: (filter) => ({
      toArray: async () => {
        const times = new Set((filter.timestamp.$in as Date[]).map((date) => date.getTime()))

        // like the driver, doubles come back as plain numbers
        return documents
          .filter((document) => times.has(document.timestamp.getTime()))
          .map((document) => ({ ...document, duration: Number(document.duration) }))
      },
    }),
    insertMany: async (batch) => {
      documents.push(...batch)
    },
  }
}

describe("ingest", () => {
  test("stores valid logs with only the fields taka-upload writes, durations as doubles", async () => {
    const store = memory()

    await expect(ingest(store, [{ ...LOG, extra: "dropped" }], NOW)).resolves.toEqual({
      stored: 1,
      duplicates: 0,
      rejected: 0,
    })

    expect(store.documents).toEqual([{ ...LOG, duration: new Double(30) }])
    expect(store.documents[0]!.duration).toBeInstanceOf(Double)
  })

  test("skips logs stored by an earlier attempt, and repeats within a batch", async () => {
    const store = memory()
    const other = { ...LOG, timestamp: new Date(NOW - 120_000) }

    await ingest(store, [LOG], NOW)

    await expect(ingest(store, [LOG, other, other], NOW)).resolves.toEqual({
      stored: 1,
      duplicates: 2,
      rejected: 0,
    })

    expect(store.documents).toHaveLength(2)
  })

  test("tells apart logs that only share their timestamp", async () => {
    const store = memory()

    await expect(
      ingest(
        store,
        [
          LOG,
          { ...LOG, name: "/work/wire/other.ts" },
          { ...LOG, duration: 31 },
          { ...LOG, editor: "VS Code" },
        ],
        NOW
      )
    ).resolves.toEqual({ stored: 4, duplicates: 0, rejected: 0 })
  })

  test.each<[string, Record<string, unknown>]>([
    ["no file", { name: "" }],
    ["a string duration", { duration: "30" }],
    ["no duration", { duration: 0 }],
    ["a duration over the limit", { duration: MAX_LOG_SECONDS + 1 }],
    ["a timestamp too old", { timestamp: new Date(NOW - MAX_AGE - 1) }],
    ["a timestamp too far ahead", { timestamp: new Date(NOW + MAX_SKEW + 1) }],
    ["a string timestamp", { timestamp: LOG.timestamp.toISOString() }],
    ["a malformed date", { date: "10/12/2026" }],
    ["a missing field", { editor: undefined }],
    ["an overlong project", { project: "p".repeat(513) }],
  ])("drops a log with %s instead of refusing the batch", async (_, change) => {
    const store = memory()

    await expect(ingest(store, [{ ...LOG, ...change }, LOG], NOW)).resolves.toEqual({
      stored: 1,
      duplicates: 0,
      rejected: 1,
    })
  })

  test("drops anything that is not a log", async () => {
    await expect(ingest(memory(), [null, 1, "log", []], NOW)).resolves.toEqual({
      stored: 0,
      duplicates: 0,
      rejected: 4,
    })
  })

  test("takes one batch at a time, so one sent twice at once is stored once", async () => {
    const store = memory()

    const results = await Promise.all([ingest(store, [LOG], NOW), ingest(store, [LOG], NOW)])

    expect(results.map((result) => result.stored).sort()).toEqual([0, 1])
    expect(store.documents).toHaveLength(1)
  })

  test("stores nothing when mongo fails, and keeps going afterwards", async () => {
    const broken: LogStore = {
      find: () => ({ toArray: () => Promise.reject(new Error("down")) }),
      insertMany: async () => {},
    }

    await expect(ingest(broken, [LOG], NOW)).rejects.toThrow("down")
    await expect(ingest(memory(), [LOG], NOW)).resolves.toMatchObject({ stored: 1 })
  })
})
