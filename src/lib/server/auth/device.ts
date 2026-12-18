import { createHash, randomBytes } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"

/**
 * device tokens let editors send logs through the bridge, and nothing else
 * every function takes the database, so the maintenance cli can use them without the server
 */

/**
 * marks takaweb tokens, so they are easy to spot in configs and secret scanners
 */
export const TOKEN_PREFIX = "takaweb_"

/**
 * longest device name
 */
export const DEVICE_NAME_MAX = 64

/**
 * how often last used is written at most, in ms, a device uploads about once a minute
 */
const TOUCH_INTERVAL = 60_000

/**
 * a device as listed, never its token
 */
export type Device = { name: string; createdAt: number; lastUsedAt: number | null }

/**
 * a device a token belongs to
 */
export type DeviceMatch = { id: string; name: string }

/**
 * hash a token, only hashes are stored
 *
 * @param token raw token
 *
 * @returns {string} device id
 */
const toDeviceId = (token: string): string => createHash("sha256").update(token).digest("hex")

/**
 * a device name, trimmed
 *
 * @param name name as given
 *
 * @throws when it is empty, too long or holds control characters
 * @returns {string} name
 */
export function deviceName(name: string): string {
  const trimmed = name.trim()

  if (!trimmed) throw new Error("give the device a name")
  if (trimmed.length > DEVICE_NAME_MAX)
    throw new Error(`use at most ${DEVICE_NAME_MAX} characters for the name`)
  if (/\p{Cc}/u.test(trimmed)) throw new Error("the name cannot hold control characters")

  return trimmed
}

/**
 * create a token for a device
 *
 * @param database takaweb database
 * @param name device name, unique
 * @param now current instant
 *
 * @throws when the name is invalid or taken
 * @returns {string} raw token, shown once and never stored
 */
export function createDeviceToken(database: DatabaseSync, name: string, now = Date.now()): string {
  const valid = deviceName(name)

  if (database.prepare("SELECT 1 FROM device_token WHERE name = ?").get(valid)) {
    throw new Error(`a device named ${valid} already exists`)
  }

  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url")

  database
    .prepare("INSERT INTO device_token (id, name, created_at) VALUES (?, ?, ?)")
    .run(toDeviceId(token), valid, now)

  return token
}

/**
 * every device, oldest first
 *
 * @param database takaweb database
 *
 * @returns {Device[]} devices
 */
export function listDevices(database: DatabaseSync): Device[] {
  const rows = database
    .prepare("SELECT name, created_at, last_used_at FROM device_token ORDER BY created_at, name")
    .all() as { name: string; created_at: number; last_used_at: number | null }[]

  return rows.map((row) => ({ name: row.name, createdAt: row.created_at, lastUsedAt: row.last_used_at }))
}

/**
 * revoke a device's token, it stops working right away
 *
 * @param database takaweb database
 * @param name device name
 *
 * @returns {boolean} whether the device existed
 */
export function revokeDevice(database: DatabaseSync, name: string): boolean {
  return Number(database.prepare("DELETE FROM device_token WHERE name = ?").run(name.trim()).changes) > 0
}

/**
 * revoke every device's token at once, for a lost device or session
 *
 * @param database takaweb database
 *
 * @returns {number} tokens revoked
 */
export const revokeAllDevices = (database: DatabaseSync): number =>
  Number(database.prepare("DELETE FROM device_token").run().changes)

/**
 * find the device a token belongs to
 *
 * @param database takaweb database
 * @param token raw token
 *
 * @returns {DeviceMatch | null} device, null for unknown or revoked tokens
 */
export function findDevice(database: DatabaseSync, token: string): DeviceMatch | null {
  // not worth hashing what can never be a token
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 128) return null

  const id = toDeviceId(token)
  const row = database.prepare("SELECT name FROM device_token WHERE id = ?").get(id) as
    { name: string } | undefined

  return row ? { id, name: row.name } : null
}

/**
 * note that a device was just used, at most once a minute
 *
 * @param database takaweb database
 * @param id device id
 * @param now current instant
 */
export function touchDevice(database: DatabaseSync, id: string, now = Date.now()) {
  database
    .prepare(
      "UPDATE device_token SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)"
    )
    .run(now, id, now - TOUCH_INTERVAL)
}
