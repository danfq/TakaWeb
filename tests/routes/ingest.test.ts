import { BSON, type Document } from "mongodb"
import { describe, expect, test, vi } from "vitest"

const mongo = vi.hoisted(() => ({ writer: true, documents: [] as Document[], down: false }))

vi.mock("@/lib/server/mongo", async (original) => ({
  ...(await original<typeof import("@/lib/server/mongo")>()),
  hasWriter: () => mongo.writer,
  writableLogs: () => ({
    find: () => ({
      toArray: async () => {
        if (mongo.down) throw new Error("down")
        return []
      },
    }),
    insertMany: async (documents: Document[]) => void mongo.documents.push(...documents),
  }),
}))

const { POST } = await import("@/pages/api/ingest")
const { onRequest } = await import("@/middleware")
const { createDeviceToken, listDevices, revokeDevice } = await import("@/lib/server/auth/device")
const { db } = await import("@/lib/server/db")
const { createAdmin } = await import("@/lib/server/auth/admin")
const { updateSettings } = await import("@/lib/server/settings")
const { context } = await import("../helpers/context")

vi.spyOn(console, "warn").mockImplementation(() => {})
vi.spyOn(console, "error").mockImplementation(() => {})

const token = createDeviceToken(db, "laptop")

const LOG = {
  name: "/work/wire/src/index.ts",
  project: "wire",
  timestamp: new Date(),
  duration: 30,
  date: "2026-12-10",
  language: "TypeScript",
  os: "darwin",
  gitBranch: "main",
  editor: "Zed",
}

/**
 * post to the ingest route
 *
 * @param body request body
 * @param headers request headers, a json body with the laptop's token by default
 *
 * @returns {Promise<Response>} response
 */
const post = async (
  body: string,
  headers: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" }
) => (await POST(context("/api/ingest", { init: { method: "POST", headers, body } }) as never)) as Response

/**
 * a batch as the bridge sends it
 *
 * @param logs logs
 *
 * @returns {string} relaxed extended json
 */
const batch = (logs: unknown[]): string => BSON.EJSON.stringify({ logs }, { relaxed: true })

// every file starts without an account, the first test creates it
let admin: number

describe("ingest route", () => {
  test("keeps the batch on the device until the admin account exists", async () => {
    const response = await post(batch([LOG]))

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: expect.stringMatching(/not set up/) })
    expect(mongo.documents).toHaveLength(0)
    expect(listDevices(db)[0]!.lastUsedAt).toBeNull()

    admin = createAdmin("hash")!
  })

  test("stores a batch sent with a device token, and notes the device was used", async () => {
    const response = await post(batch([LOG, { ...LOG, duration: "nope" }]))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ stored: 1, duplicates: 0, rejected: 1 })
    expect(mongo.documents).toHaveLength(1)
    expect(mongo.documents[0]!.timestamp).toEqual(LOG.timestamp)
    expect(listDevices(db)[0]!.lastUsedAt).toBeTypeOf("number")
  })

  test("refuses unknown, malformed and missing tokens", async () => {
    for (const authorization of [undefined, "Bearer nope", `Basic ${token}`, `Bearer ${token}x`]) {
      const response = await post(batch([LOG]), {
        "content-type": "application/json",
        ...(authorization && { authorization }),
      })

      expect(response.status).toBe(401)
      expect(response.headers.get("WWW-Authenticate")).toBe("Bearer")
    }
  })

  test("refuses read tokens, they only follow the stats", async () => {
    const reader = createDeviceToken(db, "menu bar", "read")
    const response = await post(batch([LOG]), {
      authorization: `Bearer ${reader}`,
      "content-type": "application/json",
    })

    expect(response.status).toBe(401)
    revokeDevice(db, "menu bar")
  })

  test("refuses anything but a json batch", async () => {
    const json = { authorization: `Bearer ${token}`, "content-type": "application/json" }

    expect((await post(batch([LOG]), { ...json, "content-type": "text/plain" })).status).toBe(415)
    expect((await post("{nope")).status).toBe(400)
    expect((await post(JSON.stringify({ heartbeats: [] }))).status).toBe(400)
    expect((await post(batch(Array(1001).fill(LOG)))).status).toBe(400)
    expect((await post("x".repeat(1024 * 1024 + 1))).status).toBe(413)
  })

  test("keeps the batch on the device while the server cannot store it", async () => {
    mongo.writer = false
    expect((await post(batch([LOG]))).status).toBe(503)
    mongo.writer = true

    mongo.down = true
    expect((await post(batch([LOG]))).status).toBe(503)
    mongo.down = false
  })

  test("keeps the batch on the device while the admin is not accepting logs", async () => {
    const stored = mongo.documents.length

    updateSettings(admin, { acceptLogs: false })

    const response = await post(batch([LOG]))

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: expect.stringMatching(/not accepting/) })
    expect(mongo.documents).toHaveLength(stored)

    updateSettings(admin, { acceptLogs: true })
    expect((await post(batch([{ ...LOG, duration: 31 }]))).status).toBe(200)
  })

  test("is reached without a session, and never reads the session cookie", async () => {
    const reached = vi.fn(async () => new Response("route"))
    const ctx = context("/api/ingest", { init: { method: "POST" }, cookies: { takaweb_session: "stale" } })

    const response = (await onRequest(ctx as never, reached)) as Response

    expect(response.status).toBe(200)
    expect(reached).toHaveBeenCalled()
    // a stale cookie would have been cleared if it was read
    expect(ctx.cookies.jar.get("takaweb_session")).toBe("stale")
  })

  test("stops a revoked device", async () => {
    revokeDevice(db, "laptop")

    expect((await post(batch([LOG]))).status).toBe(401)
  })

  test("slows down an address guessing tokens", async () => {
    let response: Response | undefined

    for (let attempt = 0; attempt < 40 && response?.status !== 429; attempt++) {
      response = await post(batch([LOG]), {
        authorization: "Bearer takaweb_guess",
        "content-type": "application/json",
      })
    }

    expect(response!.status).toBe(429)
    expect(response!.headers.get("Retry-After")).toMatch(/^\d+$/)
  })
})
