import { useEffect, useState, type ReactNode } from "react"
import { Trash2, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldTitle } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"

/**
 * how long the remove button waits for its confirming click
 */
const CONFIRM_WINDOW = 4000

/**
 * fired after any import, one source can bring in another's data, so every row reads its count again
 */
const IMPORTED_EVENT = "takaweb:imported"

/**
 * format a count for the current locale
 *
 * @param value count
 *
 * @returns {string} e.g. 12,345
 */
export const count = (value: number): string => value.toLocaleString()

/**
 * link to an outside page, opened in a new tab
 */
export function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="hover:text-foreground underline underline-offset-3">
      {children}
    </a>
  )
}

/**
 * what an import dialog gets from its row
 */
export type ImportDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onImported: () => void
}

/**
 * an import source in settings: how much came from it, a way to remove that, and its import dialog
 */
export default function ImportRow({
  title,
  noun,
  initial,
  idle,
  status,
  remove,
  dialog: Dialog,
}: {
  title: string
  // what is counted, plural
  noun: string
  initial: number
  // shown while nothing was imported
  idle: string
  // how much came from the source now, null when unknown
  status: () => Promise<number | null>
  remove: () => Promise<{ data?: { removed: number }; error?: { message: string } }>
  dialog: (props: ImportDialogProps) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [imported, setImported] = useState(initial)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)

  /**
   * refresh how much came from the source
   */
  const refresh = async () => {
    try {
      const next = await status()
      if (next !== null) setImported(next)
    } catch {
      // keeps the last known count, the next refresh tries again
    }
  }

  useEffect(() => {
    window.addEventListener(IMPORTED_EVENT, refresh)
    return () => window.removeEventListener(IMPORTED_EVENT, refresh)
  })

  // the confirming click has to come soon after the first
  useEffect(() => {
    if (!confirming) return

    const timer = setTimeout(() => setConfirming(false), CONFIRM_WINDOW)
    return () => clearTimeout(timer)
  }, [confirming])

  /**
   * delete what was imported, asking for a second click first
   */
  const onRemove = async () => {
    if (!confirming) return setConfirming(true)

    setConfirming(false)
    setRemoving(true)

    try {
      const { data, error } = await remove()
      setNotice(
        error || !data
          ? (error?.message ?? "Could not remove them")
          : `Removed ${count(data.removed)} ${noun}`
      )
    } catch {
      setNotice(`Could not reach TakaWeb, the ${noun} may not have been removed`)
    } finally {
      setRemoving(false)
      // the outcome may be unknown, so read back what is actually left
      refresh()
    }
  }

  return (
    <Field orientation="horizontal">
      <FieldContent className="min-w-0">
        <FieldTitle>{title}</FieldTitle>
        <FieldDescription role="status">
          {notice ?? (imported ? `${count(imported)} ${noun} imported.` : idle)}
        </FieldDescription>
      </FieldContent>

      <div className="flex shrink-0 items-center gap-1.5">
        {/* an icon until it asks for the confirming click, so the row stays on one line */}
        {!!imported && (
          <Button
            variant="ghost"
            size={confirming ? "sm" : "icon-sm"}
            className="text-destructive hover:text-destructive"
            aria-label={confirming ? `Confirm removing imported ${noun}` : `Remove imported ${noun}`}
            title={confirming ? undefined : `Remove imported ${noun}`}
            disabled={removing}
            onClick={onRemove}>
            {removing ? <Spinner /> : !confirming && <Trash2 />}
            {confirming && "Confirm"}
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setNotice(null)
            setOpen(true)
          }}>
          <Upload />
          Import
        </Button>
      </div>

      <Dialog
        open={open}
        onOpenChange={setOpen}
        onImported={() => window.dispatchEvent(new Event(IMPORTED_EVENT))}
      />
    </Field>
  )
}
