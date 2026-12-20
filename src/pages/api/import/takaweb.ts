import type { APIRoute } from "astro"
import { z } from "astro/zod"
import { heartbeatSchema, readBatch } from "@/lib/server/import-batch"
import { importHeartbeats, transferLogs } from "@/lib/server/imports"
import { hasLog, importsChanged, isLoaded, retain, whenReady } from "@/lib/server/stats/store"
import { TRANSFER_SOURCES } from "@/lib/transfer"
import { IMPORT_BATCH, IMPORT_LIMITS } from "@/lib/wakatime"

/**
 * how long a batch waits for takatime's logs to load, so it can skip the ones already there
 */
const LOAD_TIMEOUT = 10_000

/**
 * a takatime log as sent by the import, see TransferLog
 * invalid times are skipped rather than rejected, so clock skew never stalls a whole batch
 */
const log = z.object({
  start: z.number().int(),
  end: z.number().int(),
  file: z.string().max(IMPORT_LIMITS.file),
  project: z.string().max(IMPORT_LIMITS.project),
  language: z.string().max(IMPORT_LIMITS.language),
  branch: z.string().max(IMPORT_LIMITS.branch),
  editor: z.string().max(IMPORT_LIMITS.editor),
  os: z.string().max(IMPORT_LIMITS.os),
})

const body = z
  .object({
    logs: z.array(log).max(IMPORT_BATCH).default([]),
    heartbeats: z
      .array(heartbeatSchema.extend({ source: z.enum(TRANSFER_SOURCES), boundary: z.boolean() }))
      .max(IMPORT_BATCH)
      .default([]),
  })
  .refine((batch) => batch.logs.length + batch.heartbeats.length <= IMPORT_BATCH)

/**
 * store a batch of logs and heartbeats read from another takaweb's export, sent by the import worker
 */
export const POST: APIRoute = async ({ request, locals }) => {
  // the middleware only lets signed in requests through
  const batch = await readBatch(request, locals.session!, body)
  if (batch instanceof Response) return batch

  let logs = { added: 0, skipped: 0 }

  if (batch.logs.length) {
    // keeps takatime's logs loaded between batches, so an export of this same database adds nothing
    const release = retain()

    try {
      await whenReady(LOAD_TIMEOUT)

      // without them loaded, overlapping time still only counts once on the dashboard
      logs = transferLogs(batch.logs, isLoaded() ? hasLog : undefined)
    } finally {
      release()
    }
  }

  const heartbeats = batch.heartbeats.length ? importHeartbeats(batch.heartbeats) : { added: 0, skipped: 0 }

  if (logs.added || heartbeats.added) importsChanged()

  return Response.json(
    {
      logs: logs.added,
      heartbeats: heartbeats.added,
      skipped: logs.skipped + heartbeats.skipped,
    },
    { headers: { "Cache-Control": "no-store" } }
  )
}
