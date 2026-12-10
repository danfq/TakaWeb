import { BSON, ObjectId } from "mongodb"
import { describe, expect, test, vi } from "vitest"
import { httpForward, ingestUrl } from "../../scripts/dev/gateway/forward"

const LOG = {
  _id: new ObjectId(),
  project: "wire",
  timestamp: new Date("2026-12-10T12:00:00Z"),
  duration: 30,
}

/**
 * a fetch that always answers the same and remembers what it was asked
 *
 * @param respond builds the response
 *
 * @returns {Mock} fetch
 */
const fake = (respond: () => Response) => vi.fn(async (_url: URL, _init: RequestInit) => respond())

describe("ingest url", () => {
  test.each([
    ["https://taka.example.com", "https://taka.example.com/api/ingest"],
    ["https://taka.example.com/", "https://taka.example.com/api/ingest"],
    ["https://example.com/taka", "https://example.com/taka/api/ingest"],
    ["http://localhost:4321", "http://localhost:4321/api/ingest"],
    ["http://127.0.0.1:4321", "http://127.0.0.1:4321/api/ingest"],
  ])("%s posts to %s", (url, endpoint) => {
    expect(ingestUrl(url).href).toBe(endpoint)
  })

  test.each(["http://taka.example.com", "ftp://taka.example.com", "not a url"])("refuses %s", (url) => {
    expect(() => ingestUrl(url)).toThrow()
  })
})

describe("http forward", () => {
  test("posts the logs as extended json with the token, minus their _id", async () => {
    const fetcher = fake(() => Response.json({ stored: 1, duplicates: 0, rejected: 0 }))

    await expect(
      httpForward({ url: "https://taka.example.com", token: "secret" }, fetcher as never)([LOG])
    ).resolves.toEqual({ ok: true, stored: 1 })

    const [url, init] = fetcher.mock.calls[0]!
    expect(url.href).toBe("https://taka.example.com/api/ingest")
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
    })

    const { _id, ...log } = LOG
    expect(BSON.EJSON.parse(init.body as string)).toEqual({ logs: [log] })
  })

  test("counts duplicates and rejected entries as done, so they leave the queue", async () => {
    const fetcher = fake(() => Response.json({ stored: 1, duplicates: 2, rejected: 1 }))

    await expect(
      httpForward({ url: "https://t.example", token: "t" }, fetcher as never)([LOG])
    ).resolves.toEqual({
      ok: true,
      stored: 4,
    })
  })

  test.each([
    [401, "Unauthorized"],
    [403, "Unauthorized"],
    [429, "HostUnreachable"],
    [500, "HostUnreachable"],
    [502, "HostUnreachable"],
  ])("keeps the batch when takaweb answers %i", async (status, code) => {
    const fetcher = fake(() => new Response("nope", { status }))

    await expect(
      httpForward({ url: "https://t.example", token: "t" }, fetcher as never)([LOG])
    ).resolves.toMatchObject({ ok: false, code })
  })

  test("keeps the batch when takaweb is unreachable or answers nonsense", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed")
    })

    await expect(
      httpForward({ url: "https://t.example", token: "t" }, down as never)([LOG])
    ).resolves.toMatchObject({
      ok: false,
      code: "HostUnreachable",
    })

    for (const body of [{ stored: 1 }, { stored: "1", duplicates: 0, rejected: 0 }, "text"]) {
      const fetcher = fake(() => Response.json(body))

      await expect(
        httpForward({ url: "https://t.example", token: "t" }, fetcher as never)([LOG])
      ).resolves.toMatchObject({ ok: false, reason: "takaweb sent an unexpected answer" })
    }
  })
})
