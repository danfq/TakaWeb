import { db, transaction } from "@/lib/server/db"
import type { Entry } from "@/lib/server/stats/store"
import { validLog, type TransferLog } from "@/lib/transfer"
import { IMPORT_TIMEOUT, UNKNOWN, inRange, type ImportHeartbeat } from "@/lib/wakatime"

/**
 * where imported heartbeats came from, the only source for now
 */
const SOURCE = "wakatime"

/**
 * what a heartbeat says besides when and where, in column order
 */
const FIELDS = ["project", "language", "branch", "editor", "os"] as const

/**
 * what a transferred log says, in column order, every one of them tells logs apart
 */
const LOG_FIELDS = ["start", "end", "file", ...FIELDS] as const

/**
 * longest an imported log can be, heartbeats further apart are a break
 */
export const IMPORTED_MAX_DURATION = IMPORT_TIMEOUT * 1000

// loaded lazily and dropped on every change
let cache: { entries: Entry[]; maxDuration: number } | null = null
// bumped on every change, lets the store know its merged view is stale
let version = 0

/**
 * forget loaded entries after a change
 */
function changed() {
  cache = null
  version++
}

/**
 * imported heartbeats joined into logs
 * heartbeats are joined like wakatime does: each one lasts until the next, unless the gap is a break,
 * so the logs only depend on which heartbeats are stored, never on the order exports came in
 *
 * @returns {Entry[]} entries, ordered by start
 */
function joinedHeartbeats(): Entry[] {
  // at a shared instant only the last heartbeat owns what follows, so boundaries go first and real ones win
  const beats = db
    .prepare(
      `SELECT time, file, ${FIELDS.join(", ")}, boundary FROM imported_heartbeat
       WHERE source = ? ORDER BY time, boundary DESC, file`
    )
    .all(SOURCE) as (Omit<Entry, "start" | "end"> & { time: number; boundary: number })[]

  const entries: Entry[] = []

  for (let index = 0; index < beats.length - 1; index++) {
    const { time, boundary, ...beat } = beats[index]
    const end = beats[index + 1].time

    // a boundary only ends the log before it, it never owns time itself
    if (boundary) continue

    // a heartbeat sharing its instant with the next adds nothing, a long gap is a break
    if (end === time || end - time > IMPORTED_MAX_DURATION) continue

    entries.push({ start: time, end, ...beat })
  }

  return entries
}

/**
 * every imported log, joined heartbeats and transferred logs, ordered by start
 *
 * @returns cached entries and the longest of them
 */
function load(): { entries: Entry[]; maxDuration: number } {
  if (cache) return cache

  const joined = joinedHeartbeats()
  const logs = db
    .prepare(`SELECT ${LOG_FIELDS.join(", ")} FROM transferred_log ORDER BY start`)
    .all() as Entry[]

  const entries = logs.length ? [...joined, ...logs].sort((a, b) => a.start - b.start) : joined

  cache = {
    entries,
    maxDuration: logs.reduce(
      (longest, log) => Math.max(longest, log.end - log.start),
      joined.length ? IMPORTED_MAX_DURATION : 0
    ),
  }

  return cache
}

/**
 * every imported log, ordered by start
 *
 * @returns {readonly Entry[]} entries
 */
export const importedEntries = (): readonly Entry[] => load().entries

/**
 * longest imported log in ms, 0 without any
 *
 * @returns {number} ms
 */
export const importedMaxDuration = (): number => load().maxDuration

/**
 * changes whenever imported heartbeats do
 *
 * @returns {number} version
 */
export const importedVersion = (): number => version

/**
 * how many heartbeats were imported
 *
 * @returns {number} count
 */
export function importedCount(): number {
  const { count } = db
    .prepare("SELECT COUNT(*) AS count FROM imported_heartbeat WHERE source = ?")
    .get(SOURCE) as { count: number }

  return count
}

/**
 * sql for whether an incoming field replaces the stored one: it knows something,
 * and the stored one is blank, unknown or only borrowed by a boundary
 *
 * @param field column
 *
 * @returns {string} condition
 */
const takes = (field: string): string =>
  `(boundary = 1 OR ${field} IN ('', '${UNKNOWN}')) AND excluded.${field} NOT IN ('', '${UNKNOWN}')`

/**
 * store a batch of imported heartbeats, a heartbeat is its time and file
 * one already stored only fills in what it lacked, e.g. editors a token looked up, and is never rewritten,
 * so importing any export again changes nothing
 * a boundary becomes the real heartbeat once one arrives at its time and file, never the other way around
 *
 * @param heartbeats heartbeats, boundaries only come from another takaweb's export
 *
 * @returns {{ added: number; skipped: number }} counts, filled in heartbeats count as added
 */
export function importHeartbeats(heartbeats: (ImportHeartbeat & { boundary?: boolean })[]): {
  added: number
  skipped: number
} {
  // the update only runs, and only counts as a change, when a real heartbeat fills something in
  // or turns a boundary real
  const upsert = db.prepare(
    `INSERT INTO imported_heartbeat (source, time, file, ${FIELDS.join(", ")}, boundary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, time, file) DO UPDATE SET
       ${FIELDS.map((field) => `${field} = IIF(${takes(field)}, excluded.${field}, ${field})`).join(", ")},
       boundary = 0
     WHERE excluded.boundary = 0 AND (boundary = 1 OR ${FIELDS.map((field) => `(${takes(field)})`).join(" OR ")})`
  )

  const added = transaction(db, () => {
    let added = 0

    for (const beat of heartbeats) {
      // the browser filters these too, its clock can disagree with the server's
      if (!inRange(beat.time)) continue

      const { changes } = upsert.run(
        SOURCE,
        beat.time,
        beat.file,
        ...FIELDS.map((field) => beat[field]),
        beat.boundary ? 1 : 0
      )

      added += Number(changes)
    }

    return added
  })

  if (added) changed()

  return { added, skipped: heartbeats.length - added }
}

/**
 * delete every imported heartbeat, takatime's own logs are untouched
 *
 * @returns {number} heartbeats removed
 */
export function removeImported(): number {
  const { changes } = db.prepare("DELETE FROM imported_heartbeat").run()

  if (changes) changed()

  return Number(changes)
}

/**
 * how many logs came from other takaweb instances
 *
 * @returns {number} count
 */
export function transferredCount(): number {
  const { count } = db.prepare("SELECT COUNT(*) AS count FROM transferred_log").get() as { count: number }

  return count
}

/**
 * store a batch of logs exported by another takaweb, ones already stored are skipped
 *
 * @param logs logs
 * @param known whether takatime's own logs already hold one, e.g. an export of this same database
 *
 * @returns {{ added: number; skipped: number }} counts
 */
export function transferLogs(
  logs: TransferLog[],
  known: (log: TransferLog) => boolean = () => false
): { added: number; skipped: number } {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO transferred_log (${LOG_FIELDS.join(", ")})
     VALUES (${LOG_FIELDS.map(() => "?").join(", ")})`
  )

  const added = transaction(db, () => {
    let added = 0

    for (const log of logs) {
      // the browser filters these too, its clock can disagree with the server's
      if (!validLog(log) || known(log)) continue

      added += Number(insert.run(...LOG_FIELDS.map((field) => log[field])).changes)
    }

    return added
  })

  if (added) changed()

  return { added, skipped: logs.length - added }
}

/**
 * delete every log another takaweb's export brought in
 *
 * @returns {number} logs removed
 */
export function removeTransferred(): number {
  const { changes } = db.prepare("DELETE FROM transferred_log").run()

  if (changes) changed()

  return Number(changes)
}
