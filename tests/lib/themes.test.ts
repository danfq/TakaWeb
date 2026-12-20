import { expect, test } from "vitest"
import {
  SCHEME_THEMES,
  THEME_SCRIPT,
  THEME_STORAGE_KEY,
  THEMES,
  modeAfterPick,
  themePairs,
  themesFor,
} from "@/lib/themes"

/**
 * run the head script against a fake browser
 *
 * @param stored local storage contents
 * @param prefersLight whether the os is in light mode
 *
 * @returns {{ dataset: Record<string, string>, dark: boolean, scheme: string }} root state
 */
function run(stored: Record<string, string>, prefersLight: boolean) {
  const dataset: Record<string, string> = {}
  const classes = new Set<string>()
  const style = { colorScheme: "" }

  const root = {
    dataset,
    style,
    classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)) },
  }

  new Function("document", "localStorage", "matchMedia", "window", "addEventListener", THEME_SCRIPT)(
    { documentElement: root },
    {
      getItem: (key: string) => stored[key] ?? null,
      setItem: (key: string, value: string) => (stored[key] = value),
    },
    () => ({ matches: prefersLight, addEventListener: () => {} }),
    {},
    () => {}
  )

  return { dataset, dark: classes.has("dark"), scheme: style.colorScheme }
}

test("system mode falls back to takatime's light and default themes", () => {
  expect(run({}, true)).toMatchObject({ dataset: { theme: "light", themePreference: "system" }, dark: false })
  expect(run({}, false)).toMatchObject({
    dataset: { theme: "default", themePreference: "system" },
    dark: true,
  })
})

test("system mode uses the chosen theme for each scheme", () => {
  const stored = { [SCHEME_THEMES.light.key]: "catppuccin-latte", [SCHEME_THEMES.dark.key]: "nord" }

  expect(run(stored, true)).toMatchObject({
    dataset: { theme: "catppuccin-latte", themeLight: "catppuccin-latte", themeDark: "nord" },
    scheme: "light",
    dark: false,
  })
  expect(run(stored, false).dataset.theme).toBe("nord")
})

test("a forced scheme ignores the os", () => {
  const stored = {
    [THEME_STORAGE_KEY]: "dark",
    [SCHEME_THEMES.light.key]: "alucard",
    [SCHEME_THEMES.dark.key]: "dracula",
  }

  expect(run(stored, true)).toMatchObject({
    dataset: { theme: "dracula", themePreference: "dark" },
    dark: true,
  })
  expect(run({ ...stored, [THEME_STORAGE_KEY]: "light" }, false).dataset).toMatchObject({
    theme: "alucard",
    themePreference: "light",
  })
})

test("a legacy fixed theme becomes its scheme's theme", () => {
  const stored: Record<string, string> = { [THEME_STORAGE_KEY]: "dracula", [SCHEME_THEMES.dark.key]: "nord" }

  expect(run(stored, true).dataset).toMatchObject({
    theme: "dracula",
    themePreference: "dark",
    themeDark: "dracula",
  })
  expect(stored).toMatchObject({ [THEME_STORAGE_KEY]: "dark", [SCHEME_THEMES.dark.key]: "dracula" })
})

test("the light mode keeps its chosen theme", () => {
  const stored: Record<string, string> = {
    [THEME_STORAGE_KEY]: "light",
    [SCHEME_THEMES.light.key]: "rosepine-dawn",
  }

  expect(run(stored, false).dataset).toMatchObject({ theme: "rosepine-dawn", themePreference: "light" })
  expect(stored[SCHEME_THEMES.light.key]).toBe("rosepine-dawn")
})

test("a theme picked for the other scheme moves to its match", () => {
  const stored: Record<string, string> = {
    [SCHEME_THEMES.light.key]: "solarized",
    [SCHEME_THEMES.dark.key]: "gruvbox-light",
  }

  expect(run(stored, true)).toMatchObject({ dataset: { theme: "light", themeDark: "gruvbox" }, dark: false })
  expect(stored).toMatchObject({ [SCHEME_THEMES.light.key]: "light", [SCHEME_THEMES.dark.key]: "gruvbox" })
})

test("every dark theme has exactly one light match", () => {
  const dark = themesFor("dark").map((theme) => theme.id)
  const light = themesFor("light")

  expect(light).toHaveLength(dark.length)
  expect(light.map((theme) => theme.pair).sort()).toEqual([...dark].sort())
  expect(new Set(THEMES.map((theme) => theme.id)).size).toBe(THEMES.length)
  expect(themePairs()).toMatchObject({ dracula: "alucard", alucard: "dracula", solarized: "light" })
})

test("unknown stored ids fall back", () => {
  const stored = {
    [THEME_STORAGE_KEY]: "nope",
    [SCHEME_THEMES.light.key]: "system",
    [SCHEME_THEMES.dark.key]: "gone",
  }

  expect(run(stored, true).dataset).toMatchObject({
    theme: "light",
    themePreference: "system",
    themeLight: "light",
  })
  expect(run(stored, false).dataset).toMatchObject({ theme: "default", themeDark: "default" })
})

test("picking a theme keeps the mode, unless it forces the other scheme", () => {
  expect(modeAfterPick("system", "light")).toBe("system")
  expect(modeAfterPick("dark", "dark")).toBe("dark")
  expect(modeAfterPick("light", "light")).toBe("light")
  expect(modeAfterPick("dark", "light")).toBe("light")
  expect(modeAfterPick("light", "dark")).toBe("dark")
})
