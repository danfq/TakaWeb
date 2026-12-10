import { BSON, type Document } from "mongodb"
import type { Forward, Forwarded } from "./gateway"

/**
 * how long takaweb gets per batch, in ms
 *
 * taka-upload gives up on the whole upload after 10s, so this leaves it time to hear back
 */
export const TIMEOUT = 8000

/**
 * what /api/ingest answers once it is done with a batch
 *
 * every entry ends up in one of the counts, so the client can let go of all of them
 */
export type IngestResult = {
  // newly stored
  stored: number
  // already stored by an earlier attempt
  duplicates: number
  // invalid, dropped for good
  rejected: number
}

/**
 * where to send logs
 */
export type Target = {
  /**
   * takaweb's public address, e.g https://taka.example.com
   */
  url: string

  /**
   * device token
   */
  token: string
}

/**
 * the ingest endpoint of a takaweb instance, refusing plain http anywhere but loopback
 *
 * @param url takaweb's public address
 *
 * @throws when the address is invalid or would send the token in the clear
 * @returns {URL} endpoint
 */
export function ingestUrl(url: string): URL {
  const base = new URL(url)
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)

  if (base.protocol !== "https:" && !(base.protocol === "http:" && loopback)) {
    throw new Error("takaweb has to be reached over https")
  }

  // keeps any path takaweb is served under
  return new URL("api/ingest", base.href.endsWith("/") ? base : `${base.href}/`)
}

/**
 * whether a response body is an ingest result
 *
 * @param value parsed body
 *
 * @returns {boolean} result
 */
const isResult = (value: unknown): value is IngestResult =>
  typeof value === "object" &&
  value !== null &&
  (["stored", "duplicates", "rejected"] as const).every((key) =>
    Number.isInteger((value as IngestResult)[key])
  )

/**
 * forward batches to takaweb's /api/ingest
 *
 * @param target takaweb address and device token
 * @param fetcher fetch to use, for tests
 *
 * @throws when the address is invalid
 * @returns {Forward} forward
 */
export function httpForward(target: Target, fetcher: typeof fetch = fetch): Forward {
  const endpoint = ingestUrl(target.url)

  return async (documents: Document[]): Promise<Forwarded> => {
    // a retried entry gets a new _id every time, so it tells takaweb nothing
    const logs = documents.map(({ _id, ...log }) => log)

    let response: Response

    try {
      response = await fetcher(endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${target.token}`, "content-type": "application/json" },
        body: BSON.EJSON.stringify({ logs }, { relaxed: true }),
        // never hand the token to wherever a redirect points
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT),
      })
    } catch (error) {
      return {
        ok: false,
        code: "HostUnreachable",
        reason: `takaweb is unreachable: ${(error as Error).message}`,
      }
    }

    if (!response.ok) {
      // nothing in it is needed, letting go of it frees the connection
      await response.body?.cancel().catch(() => {})

      if (response.status === 401 || response.status === 403) {
        return { ok: false, code: "Unauthorized", reason: "takaweb refused the device token" }
      }

      return { ok: false, code: "HostUnreachable", reason: `takaweb answered ${response.status}` }
    }

    const result: unknown = await response.json().catch(() => null)
    if (!isResult(result))
      return { ok: false, code: "HostUnreachable", reason: "takaweb sent an unexpected answer" }

    return { ok: true, stored: result.stored + result.duplicates + result.rejected }
  }
}
