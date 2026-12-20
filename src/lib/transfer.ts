import { EXPORT_VERSION } from "@/lib/export"
import type { JsonKind, JsonPath, Visit } from "@/lib/json-stream"
import { pickSettings, type Settings } from "@/lib/settings"
import { IMPORT_LIMITS, inRange, type ImportHeartbeat } from "@/lib/wakatime"

/**
 * moves data between takaweb instances: an export from one is imported into another
 * takatime logs land in takaweb's own database, heartbeats go back to the source they came from
 */

/**
 * a takatime log as the import sends it, times in epoch ms
 */
export type TransferLog = {
  start: number
  end: number
  file: string
  project: string
  language: string
  branch: string
  editor: string
  os: string
}

/**
 * heartbeat sources an import takes back, the dashboard only reads these
 */
export const TRANSFER_SOURCES = ["wakatime"] as const

/**
 * an imported heartbeat as the import sends it, boundaries included so joined logs come out the same
 */
export type TransferHeartbeat = ImportHeartbeat & {
  source: (typeof TRANSFER_SOURCES)[number]
  boundary: boolean
}

/**
 * longest log the import takes in ms, anything longer is no real log
 */
export const MAX_TRANSFER_LOG = 24 * 60 * 60 * 1000

/**
 * settings the import may restore, whether devices may send logs belongs to the instance itself
 */
export type TransferSettings = Partial<Omit<Settings, "acceptLogs">>

/**
 * whether a log is one the dashboard can show
 *
 * @param log log
 *
 * @returns {boolean} valid
 */
export const validLog = (log: TransferLog): boolean =>
  inRange(log.start) && inRange(log.end) && log.end > log.start && log.end - log.start <= MAX_TRANSFER_LOG

/**
 * read a string field like the dashboard does, clipped so a batch is never rejected
 *
 * @param value raw value
 * @param max longest length
 *
 * @returns {string} trimmed text, empty when missing
 */
const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : ""

/**
 * read an instant as json writes dates, or as mongo's extended json does
 *
 * @param value raw value
 *
 * @returns {number} epoch ms, NaN when unreadable
 */
function instant(value: unknown): number {
  if (typeof value === "string") return Date.parse(value)
  if (typeof value === "number") return value

  const date = (value as { $date?: unknown } | null)?.$date
  if (typeof date === "string" || typeof date === "number") return instant(date)

  return NaN
}

/**
 * a log with every field read and clipped
 *
 * @param start epoch ms
 * @param end epoch ms
 * @param fields raw fields
 *
 * @returns {TransferLog | null} log, null when invalid
 */
function toLog(
  start: number,
  end: number,
  fields: {
    file: unknown
    project: unknown
    language: unknown
    branch: unknown
    editor: unknown
    os: unknown
  }
): TransferLog | null {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null

  const log: TransferLog = {
    start: Math.round(start),
    end: Math.round(end),
    file: text(fields.file, IMPORT_LIMITS.file),
    project: text(fields.project, IMPORT_LIMITS.project),
    language: text(fields.language, IMPORT_LIMITS.language),
    branch: text(fields.branch, IMPORT_LIMITS.branch),
    editor: text(fields.editor, IMPORT_LIMITS.editor),
    os: text(fields.os, IMPORT_LIMITS.os),
  }

  return validLog(log) ? log : null
}

/**
 * a takatime log document as exported, it ends at its timestamp
 *
 * @param raw document
 *
 * @returns {TransferLog | null} log, null when invalid
 */
function fromDocument(raw: unknown): TransferLog | null {
  const doc = (raw ?? {}) as Record<string, unknown>
  const end = instant(doc.timestamp)

  return toLog(end - Number(doc.duration) * 1000, end, {
    file: doc.name,
    project: doc.project,
    language: doc.language,
    branch: doc.gitBranch,
    editor: doc.editor,
    os: doc.os,
  })
}

/**
 * a log another import brought in, as exported
 *
 * @param raw log
 *
 * @returns {TransferLog | null} log, null when invalid
 */
function fromLog(raw: unknown): TransferLog | null {
  const log = (raw ?? {}) as Record<string, unknown>

  return toLog(Number(log.start), Number(log.end), log as Parameters<typeof toLog>[2])
}

/**
 * an imported heartbeat, as exported under its source
 *
 * @param raw heartbeat
 * @param source where it came from
 *
 * @returns {TransferHeartbeat | null} heartbeat, null when invalid
 */
function fromHeartbeat(raw: unknown, source: TransferHeartbeat["source"]): TransferHeartbeat | null {
  const beat = (raw ?? {}) as Record<string, unknown>
  const time = Number(beat.time)
  const file = text(beat.file, IMPORT_LIMITS.file)

  if (!inRange(time) || !file) return null

  return {
    source,
    time,
    file,
    project: text(beat.project, IMPORT_LIMITS.project),
    language: text(beat.language, IMPORT_LIMITS.language),
    branch: text(beat.branch, IMPORT_LIMITS.branch),
    editor: text(beat.editor, IMPORT_LIMITS.editor),
    os: text(beat.os, IMPORT_LIMITS.os),
    boundary: beat.boundary === true,
  }
}

/**
 * whether a key names a heartbeat source the import takes
 *
 * @param key key
 *
 * @returns {boolean} known source
 */
const isSource = (key: unknown): key is TransferHeartbeat["source"] =>
  TRANSFER_SOURCES.includes(key as TransferHeartbeat["source"])

const NOT_AN_EXPORT = "This is not a TakaWeb export, choose the file TakaWeb's export downloaded"

/**
 * reads a takaweb export as it streams in, handing over logs and heartbeats as they come
 * so an export of any size goes through with little held in memory
 */
export class TransferReader {
  private started = false
  private logs: TransferLog[] = []
  private heartbeats: TransferHeartbeat[] = []
  private settings: TransferSettings | null = null
  // values the export holds that the dashboard could not show
  private invalid = 0

  /**
   * what to do with each part of the export, for a streaming parser
   *
   * @param path where the value sits
   * @param kind what the value is
   *
   * @returns {Visit} capture logs, heartbeats, settings and the header, skip everything else
   */
  visit = (path: JsonPath, kind: JsonKind): Visit => {
    if (path.length === 0) {
      if (kind !== "object") throw new Error(NOT_AN_EXPORT)
      return "descend"
    }

    const [key] = path

    if (path.length === 1) {
      // every export starts with its header, so anything else is caught before reading the rest
      if (!this.started && key !== "takaweb") throw new Error(NOT_AN_EXPORT)

      this.started = true

      if (key === "takaweb" || key === "settings") return "capture"
      if (key === "logs" || key === "importedLogs") return kind === "array" ? "descend" : "skip"
      if (key === "imported") return kind === "object" ? "descend" : "skip"

      return "skip"
    }

    if (path.length === 2 && (key === "logs" || key === "importedLogs")) return "capture"
    if (path.length === 2 && key === "imported")
      return kind === "array" && isSource(path[1]) ? "descend" : "skip"
    if (path.length === 3 && key === "imported") return "capture"

    return "skip"
  }

  /**
   * take a value a streaming parser captured
   *
   * @param path where it sat
   * @param value parsed value
   */
  value = (path: JsonPath, value: unknown) => {
    switch (path[0]) {
      case "takaweb":
        return this.header(value)

      case "settings": {
        const { acceptLogs: _, ...settings } = pickSettings(value)
        this.settings = settings
        return
      }

      case "logs":
        return this.add(this.logs, fromDocument(value))

      case "importedLogs":
        return this.add(this.logs, fromLog(value))

      case "imported":
        if (isSource(path[1])) this.add(this.heartbeats, fromHeartbeat(value, path[1]))
    }
  }

  /**
   * check the export's header
   *
   * @param raw header
   */
  private header(raw: unknown) {
    const version = (raw as { version?: unknown } | null)?.version

    if (typeof version !== "number") throw new Error(NOT_AN_EXPORT)

    if (version > EXPORT_VERSION) {
      throw new Error("This export comes from a newer TakaWeb, update this one before importing it")
    }
  }

  /**
   * keep a value read from the export, or count it as invalid
   *
   * @param list where it goes
   * @param item value, null when invalid
   */
  private add<T>(list: T[], item: T | null) {
    if (item) list.push(item)
    else this.invalid++
  }

  /**
   * hand over everything read since the last call
   *
   * @returns what was read
   */
  take(): { logs: TransferLog[]; heartbeats: TransferHeartbeat[] } {
    const taken = { logs: this.logs, heartbeats: this.heartbeats }

    this.logs = []
    this.heartbeats = []

    return taken
  }

  /**
   * check the whole export was one, once it was read
   *
   * @returns the settings it holds, and how many values could not be shown
   */
  finish(): { settings: TransferSettings | null; invalid: number } {
    if (!this.started) throw new Error(NOT_AN_EXPORT)

    return { settings: this.settings, invalid: this.invalid }
  }
}
