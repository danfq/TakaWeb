import { describe, expect, test } from "vitest"
import {
  DEVICE_NAME_MAX,
  TOKEN_PREFIX,
  createDeviceToken,
  findDevice,
  listDevices,
  revokeAllDevices,
  revokeDevice,
  touchDevice,
} from "@/lib/server/auth/device"
import { db } from "@/lib/server/db"

describe("device tokens", () => {
  test("hands out a token once and keeps only its hash", () => {
    const token = createDeviceToken(db, "  laptop  ", "ingest", 1000)

    expect(token.startsWith(TOKEN_PREFIX)).toBe(true)
    expect(findDevice(db, token)).toEqual({ id: expect.stringMatching(/^[0-9a-f]{64}$/), name: "laptop" })
    expect(JSON.stringify(db.prepare("SELECT * FROM device_token").all())).not.toContain(token)
    expect(listDevices(db)).toEqual([{ name: "laptop", scope: "ingest", createdAt: 1000, lastUsedAt: null }])
  })

  test("keeps each token to its own scope", () => {
    const reader = createDeviceToken(db, "menu bar", "read")
    const sender = createDeviceToken(db, "editor")

    expect(findDevice(db, reader)).toBeNull()
    expect(findDevice(db, reader, "read")).toEqual({ id: expect.any(String), name: "menu bar" })
    expect(findDevice(db, sender, "read")).toBeNull()
    expect(listDevices(db).find((device) => device.name === "menu bar")?.scope).toBe("read")

    revokeDevice(db, "menu bar")
    revokeDevice(db, "editor")
  })

  test("refuses taken, empty, long or odd names", () => {
    expect(() => createDeviceToken(db, "laptop")).toThrow("already exists")
    expect(() => createDeviceToken(db, "   ")).toThrow("give the device a name")
    expect(() => createDeviceToken(db, "x".repeat(DEVICE_NAME_MAX + 1))).toThrow("at most")
    expect(() => createDeviceToken(db, "bad\nname")).toThrow("control characters")
  })

  test("only knows its own tokens", () => {
    const token = createDeviceToken(db, "desktop")

    expect(findDevice(db, token.slice(0, -1))).toBeNull()
    expect(findDevice(db, token.slice(TOKEN_PREFIX.length))).toBeNull()
    expect(findDevice(db, TOKEN_PREFIX + "x".repeat(200))).toBeNull()
    expect(findDevice(db, "")).toBeNull()
  })

  test("notes when a device was used, at most once a minute", () => {
    const token = createDeviceToken(db, "work")
    const { id } = findDevice(db, token)!
    const lastUsed = () => listDevices(db).find((device) => device.name === "work")!.lastUsedAt

    touchDevice(db, id, 100_000)
    expect(lastUsed()).toBe(100_000)

    touchDevice(db, id, 130_000)
    expect(lastUsed()).toBe(100_000)

    touchDevice(db, id, 160_000)
    expect(lastUsed()).toBe(160_000)
  })

  test("stops a revoked token right away", () => {
    const token = createDeviceToken(db, "old")

    expect(revokeDevice(db, " old ")).toBe(true)
    expect(findDevice(db, token)).toBeNull()
    expect(revokeDevice(db, "old")).toBe(false)
  })

  test("revokes every token at once", () => {
    const tokens = [createDeviceToken(db, "spare"), createDeviceToken(db, "backup")]
    const count = listDevices(db).length

    expect(revokeAllDevices(db)).toBe(count)
    expect(tokens.map((token) => findDevice(db, token))).toEqual([null, null])
    expect(listDevices(db)).toEqual([])
    expect(revokeAllDevices(db)).toBe(0)
  })
})
