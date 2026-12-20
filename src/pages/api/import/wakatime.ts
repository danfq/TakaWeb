import type { APIRoute } from "astro"
import { z } from "astro/zod"
import { heartbeatSchema, readBatch } from "@/lib/server/import-batch"
import { importHeartbeats } from "@/lib/server/imports"
import { importsChanged } from "@/lib/server/stats/store"
import { IMPORT_BATCH } from "@/lib/wakatime"

const body = z.object({ heartbeats: z.array(heartbeatSchema).max(IMPORT_BATCH) })

/**
 * store a batch of heartbeats read from a wakatime export, sent by the import worker
 */
export const POST: APIRoute = async ({ request, locals }) => {
  // the middleware only lets signed in requests through
  const batch = await readBatch(request, locals.session!, body)
  if (batch instanceof Response) return batch

  const result = importHeartbeats(batch.heartbeats)
  if (result.added) importsChanged()

  return Response.json(result, { headers: { "Cache-Control": "no-store" } })
}
