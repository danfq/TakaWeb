import { useEffect, useState, type ReactNode } from "react"
import { actions } from "astro:actions"
import {
  Clock,
  Database,
  Key,
  KeyRound,
  LayoutDashboard,
  MonitorSmartphone,
  RotateCcw,
  Settings as SettingsIcon,
  ShieldCheck,
  ShieldOff,
  UserRound,
  Antenna,
  type LucideIcon,
} from "lucide-react"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { isApple } from "@/lib/utils"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import DataExport from "@/components/settings/data-export"
import DevicesDialog from "@/components/settings/devices-dialog"
import TakawebImport from "@/components/settings/takaweb-import"
import PasswordDialog from "@/components/settings/password-dialog"
import SessionsDialog from "@/components/settings/sessions-dialog"
import { useSettings, useSettingsError, useSettingsStore } from "@/components/settings/settings-store"
import TwoFactorDialog from "@/components/settings/two-factor-dialog"
import WakatimeImport from "@/components/settings/wakatime-import"
import type { Account, SessionInfo } from "@/lib/account"
import type { Device } from "@/lib/server/auth/device"
import { keyboardMode } from "@/lib/focus"
import { DEFAULT_SETTINGS, type Settings } from "@/lib/settings"
import { RANGE_OPTIONS } from "@/lib/stats/view"

/**
 * settings categories in order, only one is open at a time
 * the summary names what is inside, so a closed category still says where a setting lives
 */
const SECTIONS = {
  display: { title: "Display", summary: "Time format and durations", icon: Clock },
  dashboard: { title: "Dashboard", summary: "Starting range, tab title and privacy", icon: LayoutDashboard },
  account: { title: "Account", summary: "Password, two-factor and sessions", icon: UserRound },
  remote: { title: "Remote", summary: "Device logs and tokens", icon: Antenna },
  data: { title: "Data", summary: "Imports and export", icon: Database },
} satisfies Record<string, { title: string; summary: string; icon: LucideIcon }>

type SectionId = keyof typeof SECTIONS

/**
 * settings options, grouped by section in order
 * a segmented choice sits on one line with its label, a switch unless choices are given
 */
const SETTINGS_OPTIONS: {
  id: keyof Settings
  section: SectionId
  title: string
  // switches only, choices explain themselves through their titles
  description?: string
  // label is shown, title is read out and shown on hover
  choices?: { value: string; label: string; title: string }[]
}[] = [
  {
    id: "timeFormat",
    section: "display",
    title: "Time format",
    choices: [
      { value: "auto", label: "Auto", title: "Follow your language" },
      { value: "12h", label: "12h", title: "12-hour clock" },
      { value: "24h", label: "24h", title: "24-hour clock" },
    ],
  },
  {
    id: "durations",
    section: "display",
    title: "Durations",
    choices: [
      { value: "short", label: "3h 12m", title: "Hours and minutes" },
      { value: "decimal", label: "3.2h", title: "Decimal hours" },
    ],
  },
  {
    id: "defaultRange",
    section: "dashboard",
    title: "Open on",
    choices: [
      { value: "last", label: "Last", title: "Wherever you left off" },
      ...RANGE_OPTIONS.map((range) => ({ value: range.value, label: range.short, title: range.label })),
    ],
  },
  {
    id: "tabTitle",
    section: "dashboard",
    title: "Time in tab title",
    description: "Today's total, with a dot while you code.",
  },
  {
    id: "hideNames",
    section: "dashboard",
    title: "Hide private details",
    description: "Blur names and IP addresses, and keep them out of the URL.",
  },
  {
    id: "acceptLogs",
    section: "remote",
    title: "Accept device logs",
    description: "When off, devices keep their logs queued until it is back on.",
  },
]

/**
 * one setting, a segmented choice or a switch
 */
function SettingField({
  option,
  value,
}: {
  option: (typeof SETTINGS_OPTIONS)[number]
  value: Settings[keyof Settings]
}) {
  const { update } = useSettingsStore()
  const id = `setting-${option.id}`

  return option.choices ? (
    // wraps below its label when the sheet is narrow
    <Field orientation="horizontal" className="flex-wrap justify-between gap-y-2">
      <FieldLabel id={id}>{option.title}</FieldLabel>

      <ToggleGroup
        aria-labelledby={id}
        spacing={0}
        className="bg-muted rounded-full p-1"
        value={[String(value)]}
        onValueChange={(next) => next[0] && update({ [option.id]: next[0] } as Partial<Settings>)}>
        {option.choices.map((choice) => (
          <ToggleGroupItem
            key={choice.value}
            value={choice.value}
            aria-label={choice.title}
            title={choice.title}
            className="text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground dark:aria-pressed:bg-input/40 h-7! min-w-0 rounded-full! px-2.5! text-xs aria-pressed:shadow-sm">
            {choice.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  ) : (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={id}>{option.title}</FieldLabel>
        {option.description && <FieldDescription>{option.description}</FieldDescription>}
      </FieldContent>

      <Switch
        id={id}
        checked={value === true}
        onCheckedChange={(checked) => update({ [option.id]: checked } as Partial<Settings>)}
      />
    </Field>
  )
}

/**
 * a category of settings that opens in place, closing whichever was open before
 */
function Section({ id, children }: { id: SectionId; children: ReactNode }) {
  const { title, summary, icon: Icon } = SECTIONS[id]

  return (
    <AccordionItem value={id}>
      <AccordionTrigger>
        <span className="flex min-w-0 items-center gap-3">
          <span className="bg-muted text-muted-foreground group-aria-expanded/accordion-trigger:text-foreground flex size-9 shrink-0 items-center justify-center rounded-xl transition-colors">
            <Icon className="size-4" />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            {title}
            <span className="text-muted-foreground truncate text-xs font-normal">{summary}</span>
          </span>
        </span>
      </AccordionTrigger>

      <AccordionContent>
        <FieldGroup className="gap-5">{children}</FieldGroup>
      </AccordionContent>
    </AccordionItem>
  )
}

/**
 * remote switches and the devices allowed to send logs through the bridge
 */
function RemoteSection({
  devices,
  onDevices,
}: {
  devices: Device[]
  onDevices: (devices: Device[]) => void
}) {
  const settings = useSettings()
  const [managing, setManaging] = useState(false)

  return (
    <Section id="remote">
      {SETTINGS_OPTIONS.filter((option) => option.section === "remote").map((option) => (
        <SettingField key={option.id} option={option} value={settings[option.id]} />
      ))}

      <Field orientation="horizontal">
        <FieldContent>
          <FieldTitle>Device tokens</FieldTitle>
          <FieldDescription>
            {devices.length
              ? `${devices.length} device${devices.length === 1 ? "" : "s"} can send logs.`
              : "No devices can send logs yet."}
          </FieldDescription>
        </FieldContent>

        <Button variant="secondary" size="sm" onClick={() => setManaging(true)}>
          <Key />
          Manage
        </Button>

        <DevicesDialog open={managing} onOpenChange={setManaging} devices={devices} onDevices={onDevices} />
      </Field>
    </Section>
  )
}

/**
 * the account password, two-factor authentication and every signed in session
 */
function AccountSection({
  sessions,
  onSessions,
  onDevices,
  twoFactor,
  onTwoFactor,
}: {
  sessions: SessionInfo[]
  onSessions: (sessions: SessionInfo[]) => void
  onDevices: (devices: Device[]) => void
  twoFactor: boolean
  onTwoFactor: (enabled: boolean) => void
}) {
  const [changing, setChanging] = useState(false)
  const [securing, setSecuring] = useState(false)
  const [listing, setListing] = useState(false)

  /**
   * show the sessions left after a password change or two-factor signed the others out
   */
  const refresh = async () => {
    try {
      const { data } = await actions.auth.sessions()
      if (data) onSessions(data)
    } catch {}
  }

  /**
   * show the sessions and devices left after a password change, which can revoke every token
   */
  const refreshAll = async () => {
    await refresh()

    try {
      const { data } = await actions.devices.list()
      if (data) onDevices(data)
    } catch {}
  }

  return (
    <Section id="account">
      <Field orientation="horizontal">
        <FieldContent>
          <FieldTitle>Password</FieldTitle>
          <FieldDescription>Signs out every other session.</FieldDescription>
        </FieldContent>

        <Button variant="secondary" size="sm" onClick={() => setChanging(true)}>
          <KeyRound />
          Change
        </Button>

        <PasswordDialog open={changing} onOpenChange={setChanging} onChanged={refreshAll} />
      </Field>

      <Field orientation="horizontal">
        <FieldContent>
          <FieldTitle>Two-factor authentication</FieldTitle>
          <FieldDescription>
            {twoFactor
              ? "On, signing in takes a code from your app."
              : "Ask for a code from an app when signing in."}
          </FieldDescription>
        </FieldContent>

        <Button variant="secondary" size="sm" onClick={() => setSecuring(true)}>
          {twoFactor ? <ShieldOff /> : <ShieldCheck />}
          {twoFactor ? "Turn off" : "Set up"}
        </Button>

        <TwoFactorDialog
          open={securing}
          onOpenChange={setSecuring}
          enabled={twoFactor}
          onChanged={(enabled) => {
            onTwoFactor(enabled)
            refresh()
          }}
        />
      </Field>

      <Field orientation="horizontal">
        <FieldContent>
          <FieldTitle>Sessions</FieldTitle>
          <FieldDescription>
            {sessions.length === 1 ? "Only this browser is" : `${sessions.length} browsers are`} signed in.
          </FieldDescription>
        </FieldContent>

        <Button variant="secondary" size="sm" onClick={() => setListing(true)}>
          <MonitorSmartphone />
          Manage
        </Button>

        <SessionsDialog
          open={listing}
          onOpenChange={setListing}
          sessions={sessions}
          onSessions={onSessions}
        />
      </Field>
    </Section>
  )
}

/**
 * settings sidebar, also opens with cmd or ctrl + comma
 */
export default function SettingsSheet({ account }: { account: Account }) {
  const [open, setOpen] = useState(false)
  const [sessions, setSessions] = useState(account.sessions)
  const [devices, setDevices] = useState(account.devices)
  const [twoFactor, setTwoFactor] = useState(account.twoFactor)
  // kept out here, so reopening the sheet returns to the same category
  const [section, setSection] = useState<SectionId[]>(["display"])
  const settings = useSettings()
  const error = useSettingsError()
  const { reset } = useSettingsStore()
  // filled in after mount, the server cannot know the platform
  const [shortcut, setShortcut] = useState<{
    label: string
    keys: string
  } | null>(null)

  const changed = SETTINGS_OPTIONS.some((option) => settings[option.id] !== DEFAULT_SETTINGS[option.id])

  useEffect(() => {
    setShortcut(isApple() ? { label: "⌘,", keys: "Meta+Comma" } : { label: "Ctrl+,", keys: "Control+Comma" })

    /**
     * open on cmd + comma on apple platforms, ctrl + comma elsewhere
     *
     * @param event key press
     */
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = isApple() ? event.metaKey : event.ctrlKey

      if (modifier && !event.altKey && !event.shiftKey && event.key === ",") {
        event.preventDefault()
        // opened by keyboard, so focus inside the sheet should show
        keyboardMode()
        setOpen(true)
      }
    }

    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  // the rendered lists show right away, sign ins and uploads elsewhere since then fill in quietly
  useEffect(() => {
    if (!open) return

    actions.auth
      .sessions()
      .then(({ data }) => data && setSessions(data))
      .catch(() => {})

    actions.devices
      .list()
      .then(({ data }) => data && setDevices(data))
      .catch(() => {})
  }, [open])

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label="Settings"
            aria-keyshortcuts={shortcut?.keys}
            title={shortcut ? `Settings (${shortcut.label})` : "Settings"}
          />
        }>
        <SettingsIcon />
      </SheetTrigger>

      <SheetContent resizable storageKey="takaweb-settings-width">
        <SheetHeader className="shortest:pt-4 shortest:pb-2 pr-36">
          <SheetTitle>Settings</SheetTitle>
          <SheetDescription>Synced across your devices.</SheetDescription>
        </SheetHeader>

        {/* lines up with the close button */}
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground absolute top-4 right-14"
          disabled={!changed}
          title="Reset settings to their defaults"
          onClick={reset}>
          <RotateCcw />
          Reset
        </Button>

        <div className="shortest:pb-4 flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-2 pb-6">
          {error && (
            <p role="alert" className="text-destructive mb-2">
              {error}
            </p>
          )}

          {/* closed categories stay mounted, so their state survives switching and page search finds them */}
          <Accordion
            hiddenUntilFound
            value={section}
            onValueChange={(next) => setSection(next as SectionId[])}>
            {(["display", "dashboard"] as const).map((id) => (
              <Section key={id} id={id}>
                {SETTINGS_OPTIONS.filter((option) => option.section === id).map((option) => (
                  <SettingField key={option.id} option={option} value={settings[option.id]} />
                ))}
              </Section>
            ))}

            <AccountSection
              sessions={sessions}
              onSessions={setSessions}
              onDevices={setDevices}
              twoFactor={twoFactor}
              onTwoFactor={setTwoFactor}
            />

            <RemoteSection devices={devices} onDevices={setDevices} />

            <Section id="data">
              <WakatimeImport imported={account.imported} />
              <TakawebImport imported={account.transferred} />
              <DataExport />
            </Section>
          </Accordion>
        </div>
      </SheetContent>
    </Sheet>
  )
}
