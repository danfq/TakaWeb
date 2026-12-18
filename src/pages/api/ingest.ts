import type { APIRoute } from "astro"
import { z } from "astro/zod"
import { BSON } from "mongodb"
import { getAdmin } from "@/lib/server/auth/admin"
import { findDevice, touchDevice } from "@/lib/server/auth/device"
import { clientIp } from "@/lib/server/client"
import { db } from "@/lib/server/db"
import { INGEST_BATCH, ingest } from "@/lib/server/ingest"
import { limits, tooManyRequests } from "@/lib/server/limiter"
import { hasWriter, writableLogs } from "@/lib/server/mongo"
import { getSettings } from "@/lib/server/settings"

/**
 * largest request accepted, a full batch of long paths stays well below it
 */
const MAX_BODY = 1024 * 1024

const body = z.object({ logs: z.array(z.unknown()).max(INGEST_BATCH) })

/**
 * an error response
 *
 * @param status http status
 * @param error message safe to show
 * @param headers extra headers
 *
 * @returns {Response} response
 */
const failure = (status: number, error: string, headers?: HeadersInit): Response =>
  Response.json({ error }, { status, headers })

/**
 * store logs sent by the bridge, authenticated with a device token instead of a session
 * the middleware lets it through without reading cookies, so only the token counts
 */
export const POST: APIRoute = async (context) => {
  const { request } = context
  const ip = clientIp(context)

  const blocked = limits.ingestFailures.wait(ip)
  if (blocked) return tooManyRequests(blocked)

  const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]
  const device = token ? findDevice(db, token) : null

  if (!device) {
    limits.ingestFailures.hit(ip)
    return failure(401, "Unknown device token", { "WWW-Authenticate": "Bearer" })
  }

  const wait = limits.ingest.take(device.id)
  if (wait) return tooManyRequests(wait)

  // checked after the token, so only real devices learn it, a 503 keeps the batch queued until it opens
  const admin = getAdmin()

  if (!admin) return failure(503, "This server is not set up yet, finish the setup in the browser")
  if (!getSettings(admin.id).acceptLogs) return failure(503, "This server is not accepting logs right now")

  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return failure(415, "Send the logs as JSON")
  }

  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY)
    return failure(413, "The batch is too large")

  const text = await request.text()
  if (text.length > MAX_BODY) return failure(413, "The batch is too large")

  let input: unknown

  try {
    // extended json, so timestamps arrive as dates
    input = BSON.EJSON.parse(text, { relaxed: true })
  } catch {
    return failure(400, "The batch is not valid JSON")
  }

  const parsed = body.safeParse(input)
  if (!parsed.success) return failure(400, "Send the logs as { logs: [...] }")

  // a 503 keeps the batch queued on the device until the server is set up
  if (!hasWriter()) return failure(503, "This server does not take logs, set MONGO_WRITER_URI")

  let result

  try {
    result = await ingest(writableLogs(), parsed.data.logs)
  } catch (error) {
    console.error("ingest: could not store logs:", error instanceof Error ? error.message : error)
    return failure(503, "The database is unavailable, try again shortly")
  }

  touchDevice(db, device.id)

  if (result.rejected) {
    console.warn(
      `ingest: dropped ${result.rejected} invalid log${result.rejected === 1 ? "" : "s"} from ${device.name}`
    )
  }

  return Response.json(result, { headers: { "Cache-Control": "no-store" } })
}
