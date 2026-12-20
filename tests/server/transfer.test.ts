import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { createGzip } from "node:zlib"
import { beforeEach, describe, expect, test } from "vitest"
import { tar } from "@/lib/server/archive"
import { createAdmin } from "@/lib/server/auth/admin"
import { createExport } from "@/lib/server/export"
import {
  importHeartbeats,
  importedEntries,
  importedMaxDuration,
  removeImported,
  removeTransferred,
  transferLogs,
  transferredCount,
} from "@/lib/server/imports"
import { updateSettings } from "@/lib/server/settings"
import { JsonScanner } from "@/lib/json-stream"
import { TransferReader, type TransferLog } from "@/lib/transfer"
import { unpack } from "@/lib/unpack"
import { EXPORT_FORMATS } from "@/lib/export"

const T = Date.UTC(2025, 5, 1, 9)
const MINUTE = 60_000

const userId = createAdmin("hash")!

/**
 * a log some minutes after the start
 *
 * @param from minutes after T it starts
 * @param to minutes after T it ends
 * @param fields fields to set
 *
 * @returns {TransferLog} log
 */
const log = (from: number, to: number, fields: Partial<TransferLog> = {}): TransferLog => ({
  start: T + from * MINUTE,
  end: T + to * MINUTE,
  file: "/src/a.ts",
  project: "takaweb",
  language: "TypeScript",
  branch: "main",
  editor: "zed",
  os: "darwin",
  ...fields,
})

/**
 * a heartbeat some minutes after the start
 *
 * @param minutes minutes after T
 * @param boundary whether it only ends the log before it
 *
 * @returns heartbeat
 */
const beat = (minutes: number, boundary = false) => ({
  time: T + minutes * MINUTE,
  file: "/src/b.ts",
  project: "other",
  language: "Go",
  branch: "",
  editor: "vscode",
  os: "linux",
  boundary,
})

/**
 * read an export the way the import worker does
 *
 * @param file export, in any format
 *
 * @returns everything the reader handed over
 */
async function readExport(file: Blob) {
  const reader = new TransferReader()
  const scanner = new JsonScanner(reader.visit, reader.value)
  const decoder = new TextDecoder()

  for await (const chunk of await unpack(file)) scanner.write(decoder.decode(chunk, { stream: true }))

  scanner.write(decoder.decode())
  scanner.end()

  return { ...reader.take(), ...reader.finish() }
}

/**
 * read a json text the way the import worker does
 *
 * @param text json
 *
 * @returns everything the reader handed over
 */
const readText = (text: string) => readExport(new Blob([text]))

describe("transferred logs", () => {
  beforeEach(() => {
    removeTransferred()
    removeImported()
  })

  test("are stored once, whatever is sent again", () => {
    expect(transferLogs([log(0, 5), log(5, 9)])).toEqual({ added: 2, skipped: 0 })
    expect(transferLogs([log(0, 5), log(9, 12)])).toEqual({ added: 1, skipped: 1 })
    expect(transferredCount()).toBe(3)
  })

  test("skip invalid logs and ones the takatime database already has", () => {
    const known = log(20, 25)

    expect(
      transferLogs(
        [log(5, 5), log(0, 60 * 25), log(1, 2, { start: 0 }), known, log(30, 31)],
        (item) => item === known
      )
    ).toEqual({ added: 1, skipped: 4 })
  })

  test("join the dashboard with joined heartbeats, ordered by start, and keep their length", () => {
    transferLogs([log(10, 50)])
    importHeartbeats([beat(0), beat(5), beat(8, true)])

    expect(importedEntries().map((entry) => [(entry.start - T) / MINUTE, (entry.end - T) / MINUTE])).toEqual([
      [0, 5],
      [5, 8],
      [10, 50],
    ])
    expect(importedMaxDuration()).toBe(40 * MINUTE)
  })

  test("removing them leaves imported heartbeats alone", () => {
    transferLogs([log(10, 50)])
    importHeartbeats([beat(0), beat(5)])

    expect(removeTransferred()).toBe(1)
    expect(importedEntries()).toHaveLength(1)
  })
})

describe("imported boundaries", () => {
  beforeEach(() => removeImported())

  test("never overwrite a real heartbeat, and turn real once one arrives", () => {
    importHeartbeats([beat(0), beat(5)])
    expect(importHeartbeats([beat(5, true)])).toEqual({ added: 0, skipped: 1 })

    importHeartbeats([beat(10, true)])
    expect(importHeartbeats([beat(10)])).toEqual({ added: 1, skipped: 0 })
  })
})

describe("takaweb export", () => {
  beforeEach(() => {
    removeTransferred()
    removeImported()
  })

  test.each(EXPORT_FORMATS.map((format) => format.value))("comes back the same from %s", async (format) => {
    updateSettings(userId, { hideNames: true, acceptLogs: false })
    transferLogs([log(10, 12), log(12, 20, { file: "/src/c.ts" })])
    importHeartbeats([beat(0), beat(5), beat(8, true)])

    const before = importedEntries()
    const { body } = await createExport(format, userId)
    const data = await readExport(await new Response(body).blob())

    // the bridge switch belongs to the instance, it never travels
    expect(data.settings).toMatchObject({ hideNames: true })
    expect(data.settings).not.toHaveProperty("acceptLogs")
    expect(data.invalid).toBe(0)
    expect(data.logs).toHaveLength(2)
    expect(data.heartbeats.map((item) => item.boundary)).toEqual([false, false, true])

    removeTransferred()
    removeImported()

    expect(transferLogs(data.logs).added).toBe(2)
    expect(importHeartbeats(data.heartbeats).added).toBe(3)
    expect(importedEntries()).toEqual(before)

    // a second import adds nothing
    expect(transferLogs(data.logs).added).toBe(0)
    expect(importHeartbeats(data.heartbeats).added).toBe(0)
  })

  test("reads takatime log documents as they end at their timestamp", async () => {
    const end = new Date(T + 10 * MINUTE)
    const data = await readText(
      JSON.stringify({
        takaweb: { version: 1 },
        settings: {},
        logs: [
          {
            _id: "665f1c2e8a1b2c3d4e5f6a7b",
            name: " /src/a.ts ",
            project: "takaweb",
            timestamp: end.toISOString(),
            duration: 90.5,
            date: "2025-06-01",
            language: "TypeScript",
            os: "darwin",
            gitBranch: "main",
            editor: "zed",
          },
          { name: "/src/a.ts", timestamp: "nope", duration: 10 },
        ],
        imported: { wakatime: [], unknown: [{ time: T, file: "/x" }] },
      })
    )

    expect(data.logs).toEqual([
      {
        start: end.getTime() - 90_500,
        end: end.getTime(),
        file: "/src/a.ts",
        project: "takaweb",
        language: "TypeScript",
        branch: "main",
        editor: "zed",
        os: "darwin",
      },
    ])
    expect(data.invalid).toBe(1)
    // sources the dashboard does not read are left out
    expect(data.heartbeats).toEqual([])
  })

  test("refuses anything else, as soon as it shows", async () => {
    await expect(readText(JSON.stringify({ days: [], user_agents: [] }))).rejects.toThrow(
      /not a TakaWeb export/
    )
    await expect(readText("[]")).rejects.toThrow(/not a TakaWeb export/)
    await expect(readText("{}")).rejects.toThrow(/not a TakaWeb export/)
    await expect(readText(JSON.stringify({ takaweb: { version: 99 } }))).rejects.toThrow(/newer TakaWeb/)
  })
})

describe("unpack", () => {
  test("finds the export inside a repacked archive, or says it is missing", async () => {
    const { body } = await createExport("zip", userId)
    const zip = Buffer.from(await new Response(body).arrayBuffer())

    // the same archive with the export renamed in every header, names keep their length so offsets hold
    const renamed = Buffer.from(
      zip.toString("latin1").replaceAll("takaweb-export.json", "something-else.json"),
      "latin1"
    )

    await expect(unpack(new Blob([renamed]))).rejects.toThrow(/has no takaweb-export.json/)
  })

  test("reads a tarball repacked into a folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "takaweb-unpack-test-"))
    const json = join(dir, "export.json")
    const readme = join(dir, "readme.txt")

    writeFileSync(json, JSON.stringify({ takaweb: { version: 2 }, importedLogs: [log(0, 3)] }))
    writeFileSync(readme, "x".repeat(700))

    const archive = Readable.from(
      tar([
        { name: "backup/readme.txt", path: readme },
        { name: "backup/takaweb-export.json", path: json },
      ])
    ).pipe(createGzip())

    const data = await readExport(await new Response(Readable.toWeb(archive) as ReadableStream).blob())

    expect(data.logs).toEqual([log(0, 3)])
  })
})
