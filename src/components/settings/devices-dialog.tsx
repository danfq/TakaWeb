import { useState } from "react"
import { actions } from "astro:actions"
import { Check, Copy, Eye, Key, Plus, Trash } from "lucide-react"
import { useLocale } from "@/components/dashboard/locale"
import { useActionForm } from "@/components/auth/use-action-form"
import { useNamesHidden } from "@/components/settings/settings-store"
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
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import type { Device, Scope } from "@/lib/server/auth/device"

/**
 * stands for every device, a symbol so no device name can match it
 */
const ALL = Symbol("all")

/**
 * a device name, or every device
 */
type Target = string | typeof ALL

/**
 * when a device was created or last used, in the dashboard's locale and timezone
 *
 * @param ms epoch ms
 * @param locale locale
 * @param tz timezone
 * @param hour12 time format
 *
 * @returns {string} e.g. Nov 22, 2026, 9:30 PM
 */
const formatted = (ms: number, locale: string, tz: string, hour12?: boolean): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: tz, hour12 }).format(
    ms
  )

/**
 * a token that was just created, shown only until the dialog closes
 */
function NewToken({ name, token, scope }: { name: string; token: string; scope: Scope }) {
  const hidden = useNamesHidden()
  const [copied, setCopied] = useState(false)

  /**
   * copy the token, works while it is blurred too
   */
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  return (
    <div role="status" className="bg-muted flex flex-col gap-2 rounded-2xl p-3">
      <p className="text-xs">
        Token for{" "}
        <span data-sensitive className="font-medium">
          {name}
        </span>
        , shown only once:
      </p>

      <div className="flex items-center gap-2">
        <code data-sensitive className="min-w-0 flex-1 font-mono text-xs break-all select-all">
          {token}
        </code>

        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label={copied ? "Copied" : "Copy token"}
          title={copied ? "Copied" : "Copy token"}
          onClick={copy}>
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>

      {scope === "read" ? (
        <p className="text-muted-foreground text-xs">
          Paste it into the app along with your TakaWeb address. It can follow your stats and nothing else.
        </p>
      ) : (
        <p className="text-muted-foreground text-xs">
          Set it as <code className="text-foreground">TAKAWEB_TOKEN</code> in{" "}
          <code className="text-foreground">~/.takatime.json</code> on that device, along with{" "}
          <code className="text-foreground">TAKAWEB_URL</code>.
        </p>
      )}

      {hidden && (
        <p className="text-muted-foreground text-xs">
          Turn off <span className="text-foreground">Hide private details</span> to see it.
        </p>
      )}
    </div>
  )
}

/**
 * one device, with a way to revoke its token once confirmed
 */
function DeviceRow({
  device,
  busy,
  revoking,
  confirming,
  onConfirm,
  onRevoke,
}: {
  device: Device
  busy: boolean
  revoking: boolean
  confirming: boolean
  // ask to revoke, or stop asking with false
  onConfirm: (confirming: boolean) => void
  onRevoke: () => void
}) {
  const { locale, tz, hour12 } = useLocale()

  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <div className="bg-muted mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full">
        {device.scope === "read" ? <Eye className="size-4" /> : <Key className="size-4" />}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p data-sensitive className="truncate font-medium">
          {device.name}
        </p>
        <p className="text-muted-foreground text-xs">
          {device.scope === "read" && "Read only · "}
          Created{" "}
          <time dateTime={new Date(device.createdAt).toISOString()}>
            {formatted(device.createdAt, locale, tz, hour12)}
          </time>
          {" · "}
          {device.lastUsedAt === null ? (
            "Never used"
          ) : (
            <>
              Last used{" "}
              <time dateTime={new Date(device.lastUsedAt).toISOString()}>
                {formatted(device.lastUsedAt, locale, tz, hour12)}
              </time>
            </>
          )}
        </p>
      </div>

      {confirming || revoking ? (
        // a revoked token cannot come back, the device needs a new one
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => onConfirm(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            aria-label={`Revoke ${device.name}, it stops working right away`}
            disabled={busy}
            autoFocus
            onClick={onRevoke}>
            {revoking ? <Spinner /> : <Trash />}
            Revoke
          </Button>
        </div>
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-destructive shrink-0"
          aria-label={`Revoke ${device.name}`}
          title="Revoke this token, it stops working right away"
          disabled={busy}
          onClick={() => onConfirm(true)}>
          <Trash />
        </Button>
      )}
    </li>
  )
}

/**
 * every device that can send logs through the bridge, backed by the same engine as takaweb token
 */
export default function DevicesDialog({
  open,
  onOpenChange,
  devices,
  onDevices,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  devices: Device[]
  onDevices: (devices: Device[]) => void
}) {
  // the device being revoked, or all of them
  const [busy, setBusy] = useState<Target | null>(null)
  // the device asked about, or all of them, one at a time
  const [confirming, setConfirming] = useState<Target | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<{ name: string; token: string; scope: Scope } | null>(null)

  const create = useActionForm(actions.devices.create, (data, form) => {
    const fields = new FormData(form)
    const name = String(fields.get("name") ?? "").trim()

    setCreated({ name, token: data.token, scope: fields.has("read") ? "read" : "ingest" })
    onDevices(data.devices)
    form.reset()
  })

  /**
   * revoke tokens and show what is left
   *
   * @param target device name, or ALL for every device
   */
  const revoke = async (target: Target) => {
    setBusy(target)
    setError(null)

    try {
      const { data, error } =
        target === ALL ? await actions.devices.revokeAll() : await actions.devices.revoke({ name: target })

      if (error) setError(error.message)
      else {
        onDevices(data)
        // a revoked token is no use to copy anymore
        if (target === ALL || created?.name === target) setCreated(null)
      }
    } catch {
      setError("Could not reach TakaWeb, check your connection and try again")
    }

    setBusy(null)
    setConfirming(null)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        // the token is shown once, closing forgets it
        setCreated(null)
        setConfirming(null)
        setError(null)
        create.clear()
      }}>
      {/* a single shrinkable column, so long names and tokens wrap instead of widening the dialog */}
      <DialogContent className="grid-cols-[minmax(0,1fr)] gap-5 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Device tokens</DialogTitle>
          <DialogDescription>
            Editors send logs through the bridge with these, and apps follow your stats with read only ones.
            Revoke any you no longer use.
          </DialogDescription>
        </DialogHeader>

        {/* a token outlives every session, so it takes the password like other credential changes */}
        <form onSubmit={create.onSubmit} className="flex flex-col gap-3">
          <input type="text" name="username" value="admin" autoComplete="username" readOnly hidden />

          <div className="grid gap-3 sm:grid-cols-2">
            <Field data-invalid={!!create.fields.name}>
              <FieldLabel htmlFor="device-name">New device</FieldLabel>
              <Input
                id="device-name"
                name="name"
                placeholder="e.g. laptop"
                autoComplete="off"
                aria-invalid={!!create.fields.name}
                required
              />
              <FieldError errors={create.fields.name} />
            </Field>

            <Field data-invalid={!!create.fields.password}>
              <FieldLabel htmlFor="device-password">Password</FieldLabel>
              <Input
                id="device-password"
                name="password"
                type="password"
                autoComplete="current-password"
                aria-invalid={!!create.fields.password}
                required
              />
              <FieldError errors={create.fields.password} />
            </Field>
          </div>

          {/* read tokens open the live stream and nothing else */}
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="device-read">Read only</FieldLabel>
              <FieldDescription>For apps that show your stats. It cannot send logs.</FieldDescription>
            </FieldContent>

            <Switch id="device-read" name="read" />
          </Field>

          <Button type="submit" variant="secondary" className="self-end" disabled={create.pending}>
            {create.pending ? <Spinner /> : <Plus />}
            Create
          </Button>
        </form>

        {created && <NewToken {...created} />}

        {devices.length ? (
          // many devices scroll here, the dialog itself stays on screen
          <ul className="divide-border -mr-2 flex max-h-[min(45svh,22rem)] scrollbar-thin flex-col divide-y overflow-y-auto pr-2">
            {devices.map((device) => (
              <DeviceRow
                key={device.name}
                device={device}
                busy={busy !== null}
                revoking={busy === device.name}
                confirming={confirming === device.name}
                onConfirm={(next) => setConfirming(next ? device.name : null)}
                onRevoke={() => revoke(device.name)}
              />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-center text-xs">
            No devices yet, create one above or with <code>takaweb token create</code>.
          </p>
        )}

        {(error ?? create.error) && (
          <p role="alert" className="text-destructive">
            {error ?? create.error}
          </p>
        )}

        <DialogFooter>
          {/* the way back from a lost device or session, every editor then needs a new token */}
          {devices.length > 1 &&
            (confirming === ALL || busy === ALL ? (
              <>
                <Button variant="ghost" disabled={busy !== null} onClick={() => setConfirming(null)}>
                  Cancel
                </Button>
                <Button variant="destructive" disabled={busy !== null} autoFocus onClick={() => revoke(ALL)}>
                  {busy === ALL ? <Spinner /> : <Trash />}
                  Revoke all {devices.length}
                </Button>
              </>
            ) : (
              <Button variant="secondary" disabled={busy !== null} onClick={() => setConfirming(ALL)}>
                <Trash />
                Revoke all
              </Button>
            ))}

          {confirming !== ALL && busy !== ALL && <DialogClose render={<Button />}>Done</DialogClose>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
