import { useEffect, useRef, useState } from "react"
import { actions } from "astro:actions"
import { CircleAlert, CircleCheck, FileArchive, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import ImportRow, { count, type ImportDialogProps } from "@/components/settings/import-row"
import type { TransferCounts, TransferMessage, TransferRequest } from "@/components/settings/transfer.worker"
import type { TransferSettings } from "@/lib/transfer"

type Phase =
  | { state: "form"; error?: string }
  | { state: "working"; message: string }
  | { state: "done"; message: string; warning?: string }

/**
 * what an import added, in words
 *
 * @param counts counts
 *
 * @returns {string} e.g. 1,234 logs and 56 WakaTime heartbeats
 */
function added({ logs, heartbeats }: TransferCounts): string {
  const parts = [
    logs && `${count(logs)} ${logs === 1 ? "log" : "logs"}`,
    heartbeats && `${count(heartbeats)} WakaTime ${heartbeats === 1 ? "heartbeat" : "heartbeats"}`,
  ].filter(Boolean)

  return parts.join(" and ")
}

/**
 * how a finished import went
 *
 * @param counts counts
 * @param invalid entries that could not be read
 *
 * @returns {string} summary
 */
function summary(counts: TransferCounts, invalid: number): string {
  const total = counts.logs + counts.heartbeats

  return [
    total
      ? `Added ${added(counts)} to your dashboard.`
      : counts.skipped
        ? "Nothing new, everything in this export is already here."
        : "This export holds no coding time.",
    total && counts.skipped && `${count(counts.skipped)} were already here.`,
    invalid && `${count(invalid)} could not be read and were left out.`,
  ]
    .filter(Boolean)
    .join(" ")
}

/**
 * apply the settings an export holds
 *
 * @param settings settings
 *
 * @returns {Promise<string | undefined>} a warning when they could not be applied
 */
async function restore(settings: TransferSettings | null): Promise<string | undefined> {
  if (!settings || !Object.keys(settings).length) return "The export holds no settings to restore."

  try {
    const { error } = await actions.settings.update(settings)
    if (error) return `Your settings could not be restored: ${error.message}`
  } catch {
    return "Your settings could not be restored, could not reach TakaWeb."
  }
}

/**
 * explains the import, then runs it once confirmed
 */
function ImportDialog({ open, onOpenChange, onImported }: ImportDialogProps) {
  const input = useRef<HTMLInputElement>(null)
  const worker = useRef<Worker | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [settings, setSettings] = useState(false)
  const [phase, setPhase] = useState<Phase>({ state: "form" })

  const working = phase.state === "working"

  // start over each time it opens
  useEffect(() => {
    if (!open) return

    setFile(null)
    setSettings(false)
    setPhase({ state: "form" })
  }, [open])

  // an import never outlives the page
  useEffect(() => () => worker.current?.terminate(), [])

  /**
   * unpack the export and send it over in batches while reading it
   */
  const run = () => {
    if (!file) return

    setPhase({ state: "working", message: "Opening export" })

    // reading and sending happen in a worker, so the tab stays responsive for any export size
    const job = new Worker(new URL("./transfer.worker.ts", import.meta.url), { type: "module" })
    worker.current = job

    /**
     * stop the worker once it is finished
     */
    const finish = () => {
      job.terminate()
      if (worker.current === job) worker.current = null
    }

    job.onmessage = async ({ data }: MessageEvent<TransferMessage>) => {
      switch (data.type) {
        case "progress": {
          const percent = data.size ? Math.min(100, Math.floor((data.read / data.size) * 100)) : 0
          const so = added(data)

          return setPhase({
            state: "working",
            message: `Importing, ${percent}% read${so ? `. Added ${so} so far` : ""}`,
          })
        }

        case "done": {
          finish()
          if (data.logs || data.heartbeats) onImported()

          const warning = settings ? await restore(data.settings) : undefined

          return setPhase({
            state: "done",
            message: [summary(data, data.invalid), settings && !warning && "Your settings were restored."]
              .filter(Boolean)
              .join(" "),
            warning,
          })
        }

        case "failed": {
          finish()

          const saved = data.logs || data.heartbeats
          if (saved) onImported()

          // earlier batches stay saved
          return setPhase({
            state: "form",
            error: saved
              ? `${data.message}. ${added(data)} were saved before it stopped, importing again picks up the rest.`
              : data.message,
          })
        }
      }
    }

    job.onerror = () => {
      finish()
      setPhase({ state: "form", error: "The import stopped unexpectedly, try again" })
    }

    job.postMessage({ file } satisfies TransferRequest)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !working && onOpenChange(next)}>
      {/* a single shrinkable column, so long file names truncate instead of widening the dialog */}
      <DialogContent className="grid-cols-[minmax(0,1fr)] gap-5 sm:max-w-lg" showCloseButton={!working}>
        <DialogHeader>
          <DialogTitle>Import from TakaWeb</DialogTitle>
          <DialogDescription>
            Bring your coding time over from another TakaWeb, e.g. from a local one to a remote one.
          </DialogDescription>
        </DialogHeader>

        {phase.state === "form" ? (
          <div className="flex flex-col gap-4">
            <ol className="flex list-decimal flex-col gap-1.5 pl-5">
              <li>
                On the other TakaWeb, open <strong className="font-medium">Settings → Data → Export</strong>{" "}
                and download it in any format.
              </li>
              <li>
                Choose that file below. It is read in your browser, in the background, and saved to this
                TakaWeb&apos;s own database.
              </li>
            </ol>

            <ul className="text-muted-foreground flex list-disc flex-col gap-1 pl-5">
              <li>
                Your TakaTime database is never written to, so imported logs show here only, not in
                TakaTime&apos;s own tools.
              </li>
              <li>
                Logs this TakaWeb already has are skipped, and importing again adds nothing new. You can
                remove imported logs from settings.
              </li>
              <li>Time the other TakaWeb imported from WakaTime comes along too, under WakaTime.</li>
            </ul>

            <div className="flex min-w-0 items-center gap-3">
              <input
                ref={input}
                type="file"
                accept=".json,.zip,.gz,.tgz,application/json,application/zip,application/gzip"
                className="sr-only"
                tabIndex={-1}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null)
                  event.target.value = ""
                }}
              />
              <Button variant="secondary" className="shrink-0" onClick={() => input.current?.click()}>
                <FileArchive />
                {file ? "Change file" : "Choose export"}
              </Button>
              <span className="text-muted-foreground truncate" title={file?.name}>
                {file?.name ?? "No file chosen"}
              </span>
            </div>

            <Field orientation="horizontal" className="bg-muted/50 rounded-2xl p-4">
              <FieldContent>
                <FieldLabel htmlFor="takaweb-import-settings">Restore settings too</FieldLabel>
                <FieldDescription>
                  Display and dashboard settings replace yours. Whether devices may send logs stays as it is
                  here.
                </FieldDescription>
              </FieldContent>
              <Switch id="takaweb-import-settings" checked={settings} onCheckedChange={setSettings} />
            </Field>

            {phase.error && (
              <p role="alert" className="text-destructive">
                {phase.error}
              </p>
            )}
          </div>
        ) : (
          <div role="status" className="flex flex-col gap-3 py-4">
            <div className="flex items-center gap-3">
              {phase.state === "working" ? (
                <Spinner className="size-5" />
              ) : (
                <CircleCheck className="size-5 shrink-0 text-emerald-500" />
              )}
              <p>{phase.message}</p>
            </div>

            {phase.state === "done" && phase.warning && (
              <p className="text-muted-foreground flex items-center gap-3">
                <CircleAlert className="size-5 shrink-0" />
                {phase.warning}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {phase.state === "form" ? (
            <>
              <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
              <Button disabled={!file} onClick={run}>
                <Upload />
                Import
              </Button>
            </>
          ) : (
            <Button disabled={working} onClick={() => onOpenChange(false)}>
              Done
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * takaweb import entry in settings, with a way to remove the logs it brought in
 */
export default function TakawebImport({ imported }: { imported: number }) {
  return (
    <ImportRow
      title="TakaWeb"
      noun="logs"
      initial={imported}
      idle="Move your data over from another TakaWeb."
      status={async () => (await actions.takaweb.status()).data?.imported ?? null}
      remove={() => actions.takaweb.remove()}
      dialog={ImportDialog}
    />
  )
}
