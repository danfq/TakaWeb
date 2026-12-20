/**
 * a takatime theme palette, same fields as its ThemeConfig
 */
export type Palette = {
  background: string
  text: string
  subtext: string
  bar: string
  colors: [string, string, string, string]
}

export type Theme = {
  id: string
  name: string
  light?: boolean
  // the dark theme a light one mirrors, so a theme picked for the wrong scheme can move to its match
  pair?: string
  palette: Palette
}

/**
 * every takatime theme, ported from its internal/types/themes.go, each dark one followed by a light match
 * takatime's own light theme mirrors solarized
 */
export const THEMES: Theme[] = [
  {
    id: "default",
    name: "Default",
    palette: {
      background: "#0d1117",
      text: "#ffffff",
      subtext: "#8b949e",
      bar: "#30363d",
      colors: ["#58a6ff", "#2ea043", "#e3b341", "#f78166"],
    },
  },
  {
    id: "default-light",
    name: "Default Light",
    light: true,
    pair: "default",
    palette: {
      background: "#ffffff",
      text: "#1f2328",
      subtext: "#656d76",
      bar: "#eaeef2",
      colors: ["#0969da", "#1a7f37", "#9a6700", "#cf222e"],
    },
  },
  {
    id: "light",
    name: "Light",
    light: true,
    pair: "solarized",
    palette: {
      background: "#fdf6e3",
      text: "#657b83",
      subtext: "#93a1a1",
      bar: "#eee8d5",
      colors: ["#268bd2", "#859900", "#b58900", "#d33682"],
    },
  },
  {
    id: "dracula",
    name: "Dracula",
    palette: {
      background: "#282a36",
      text: "#f8f8f2",
      subtext: "#6272a4",
      bar: "#44475a",
      colors: ["#bd93f9", "#50fa7b", "#ff79c6", "#8be9fd"],
    },
  },
  {
    id: "alucard",
    name: "Alucard",
    light: true,
    pair: "dracula",
    palette: {
      background: "#fffbeb",
      text: "#1f1f1f",
      subtext: "#6c664b",
      bar: "#ece6cf",
      colors: ["#644ac9", "#14710a", "#a3144d", "#036a96"],
    },
  },
  {
    id: "nord",
    name: "Nord",
    palette: {
      background: "#2e3440",
      text: "#d8dee9",
      subtext: "#4c566a",
      bar: "#3b4252",
      colors: ["#88c0d0", "#a3be8c", "#81a1c1", "#bf616a"],
    },
  },
  {
    id: "nord-light",
    name: "Nord Light",
    light: true,
    pair: "nord",
    palette: {
      background: "#eceff4",
      text: "#2e3440",
      subtext: "#616e88",
      bar: "#d8dee9",
      colors: ["#5e81ac", "#5d8a4a", "#4c6f9c", "#bf616a"],
    },
  },
  {
    id: "gruvbox",
    name: "Gruvbox",
    palette: {
      background: "#282828",
      text: "#ebdbb2",
      subtext: "#928374",
      bar: "#3c3836",
      colors: ["#fabd2f", "#b8bb26", "#fe8019", "#fb4934"],
    },
  },
  {
    id: "gruvbox-light",
    name: "Gruvbox Light",
    light: true,
    pair: "gruvbox",
    palette: {
      background: "#fbf1c7",
      text: "#3c3836",
      subtext: "#7c6f64",
      bar: "#ebdbb2",
      colors: ["#b57614", "#79740e", "#af3a03", "#9d0006"],
    },
  },
  {
    id: "monokai",
    name: "Monokai",
    palette: {
      background: "#272822",
      text: "#f8f8f2",
      subtext: "#75715e",
      bar: "#3e3d32",
      colors: ["#a6e22e", "#f92672", "#66d9ef", "#fd971f"],
    },
  },
  {
    id: "monokai-light",
    name: "Monokai Light",
    light: true,
    pair: "monokai",
    palette: {
      background: "#faf4f2",
      text: "#29242a",
      subtext: "#7d787a",
      bar: "#ebe5e3",
      colors: ["#218c5f", "#e14775", "#1c8ca8", "#e16032"],
    },
  },
  {
    id: "cyberpunk",
    name: "Cyberpunk",
    palette: {
      background: "#0b0e14",
      text: "#e0f7fa",
      subtext: "#ff0055",
      bar: "#181c25",
      colors: ["#00ff9f", "#f6019d", "#03a9f4", "#ffeb3b"],
    },
  },
  {
    id: "cyberpunk-light",
    name: "Cyberpunk Light",
    light: true,
    pair: "cyberpunk",
    palette: {
      background: "#f4f6fb",
      text: "#0b0e14",
      subtext: "#d6004a",
      bar: "#e1e6f0",
      colors: ["#00875a", "#c8007e", "#0277bd", "#b08900"],
    },
  },
  {
    id: "tokyonight",
    name: "Tokyo Night",
    palette: {
      background: "#1a1b26",
      text: "#c0caf5",
      subtext: "#565f89",
      bar: "#24283b",
      colors: ["#7aa2f7", "#9ece6a", "#e0af68", "#f7768e"],
    },
  },
  {
    id: "tokyonight-day",
    name: "Tokyo Night Day",
    light: true,
    pair: "tokyonight",
    palette: {
      background: "#e1e2e7",
      text: "#3760bf",
      subtext: "#6c74a0",
      bar: "#c4c8da",
      colors: ["#2e7de9", "#587539", "#8c6c3e", "#f52a65"],
    },
  },
  {
    id: "everforest",
    name: "Everforest",
    palette: {
      background: "#2b3339",
      text: "#d3c6aa",
      subtext: "#7a8478",
      bar: "#374145",
      colors: ["#a7c080", "#7fbbb3", "#dbbc7f", "#e67e80"],
    },
  },
  {
    id: "everforest-light",
    name: "Everforest Light",
    light: true,
    pair: "everforest",
    palette: {
      background: "#fdf6e3",
      text: "#5c6a72",
      subtext: "#829181",
      bar: "#efebd4",
      colors: ["#708c00", "#3a94c5", "#c99000", "#f85552"],
    },
  },
  {
    id: "iceberg",
    name: "Iceberg",
    palette: {
      background: "#161821",
      text: "#d2d4de",
      subtext: "#6b7089",
      bar: "#1e2132",
      colors: ["#84a0c6", "#a093c7", "#89b8c2", "#e27878"],
    },
  },
  {
    id: "iceberg-light",
    name: "Iceberg Light",
    light: true,
    pair: "iceberg",
    palette: {
      background: "#e8e9ec",
      text: "#33374c",
      subtext: "#6f7590",
      bar: "#d2d4de",
      colors: ["#2d539e", "#7759b4", "#3f83a6", "#cc517a"],
    },
  },
  {
    id: "sunset",
    name: "Sunset",
    palette: {
      background: "#1f1d2b",
      text: "#f8f8f2",
      subtext: "#a599e9",
      bar: "#2a273f",
      colors: ["#ff9e64", "#ffd580", "#ff6b6b", "#c678dd"],
    },
  },
  {
    id: "sunrise",
    name: "Sunrise",
    light: true,
    pair: "sunset",
    palette: {
      background: "#fff7f0",
      text: "#3b2f4a",
      subtext: "#8a6fbf",
      bar: "#f3e3d8",
      colors: ["#e8590c", "#c48a00", "#e03131", "#9c36b5"],
    },
  },
  {
    id: "deepocean",
    name: "Deep Ocean",
    palette: {
      background: "#0f172a",
      text: "#e2e8f0",
      subtext: "#64748b",
      bar: "#1e293b",
      colors: ["#38bdf8", "#22c55e", "#f59e0b", "#ef4444"],
    },
  },
  {
    id: "shoreline",
    name: "Shoreline",
    light: true,
    pair: "deepocean",
    palette: {
      background: "#f8fafc",
      text: "#0f172a",
      subtext: "#64748b",
      bar: "#e2e8f0",
      colors: ["#0284c7", "#16a34a", "#d97706", "#dc2626"],
    },
  },
  {
    id: "midnight",
    name: "Midnight Purple",
    palette: {
      background: "#1b1325",
      text: "#e9d8fd",
      subtext: "#9f7aea",
      bar: "#2d1b3f",
      colors: ["#c084fc", "#60a5fa", "#34d399", "#f472b6"],
    },
  },
  {
    id: "lavender",
    name: "Lavender",
    light: true,
    pair: "midnight",
    palette: {
      background: "#faf5ff",
      text: "#3b0764",
      subtext: "#7c3aed",
      bar: "#ede9fe",
      colors: ["#9333ea", "#2563eb", "#059669", "#db2777"],
    },
  },
  {
    id: "catppuccin",
    name: "Catppuccin",
    palette: {
      background: "#1e1e2e",
      text: "#cdd6f4",
      subtext: "#6c7086",
      bar: "#313244",
      colors: ["#89b4fa", "#a6e3a1", "#f9e2af", "#f38ba8"],
    },
  },
  {
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    light: true,
    pair: "catppuccin",
    palette: {
      background: "#eff1f5",
      text: "#4c4f69",
      subtext: "#7c7f93",
      bar: "#ccd0da",
      colors: ["#1e66f5", "#40a02b", "#df8e1d", "#d20f39"],
    },
  },
  {
    id: "solarized",
    name: "Solarized",
    palette: {
      background: "#002b36",
      text: "#93a1a1",
      subtext: "#586e75",
      bar: "#073642",
      colors: ["#268bd2", "#859900", "#b58900", "#dc322f"],
    },
  },
  {
    id: "onedark",
    name: "One Dark",
    palette: {
      background: "#282c34",
      text: "#abb2bf",
      subtext: "#5c6370",
      bar: "#3a3f4b",
      colors: ["#61afef", "#98c379", "#e5c07b", "#e06c75"],
    },
  },
  {
    id: "onelight",
    name: "One Light",
    light: true,
    pair: "onedark",
    palette: {
      background: "#fafafa",
      text: "#383a42",
      subtext: "#80828b",
      bar: "#e5e5e6",
      colors: ["#4078f2", "#50a14f", "#c18401", "#e45649"],
    },
  },
  {
    id: "material",
    name: "Material",
    palette: {
      background: "#263238",
      text: "#eeffff",
      subtext: "#546e7a",
      bar: "#37474f",
      colors: ["#82aaff", "#c3e88d", "#ffcb6b", "#f07178"],
    },
  },
  {
    id: "material-lighter",
    name: "Material Lighter",
    light: true,
    pair: "material",
    palette: {
      background: "#fafafa",
      text: "#37474f",
      subtext: "#78909c",
      bar: "#e7eaec",
      colors: ["#6182b8", "#7ca03f", "#e2931d", "#e53935"],
    },
  },
  {
    id: "synthwave",
    name: "Synthwave",
    palette: {
      background: "#241b2f",
      text: "#f8f8f2",
      subtext: "#ff7edb",
      bar: "#34294f",
      colors: ["#36f9f6", "#72f1b8", "#fede5d", "#ff5c8a"],
    },
  },
  {
    id: "synthwave-day",
    name: "Synthwave Day",
    light: true,
    pair: "synthwave",
    palette: {
      background: "#fdf4ff",
      text: "#2a1b3d",
      subtext: "#d6338a",
      bar: "#f3e1f5",
      colors: ["#0891b2", "#059669", "#ca8a04", "#e11d48"],
    },
  },
  {
    id: "rosepine",
    name: "Rosé Pine",
    palette: {
      background: "#191724",
      text: "#e0def4",
      subtext: "#908caa",
      bar: "#1f1d2e",
      colors: ["#eb6f92", "#f6c177", "#ebbcba", "#31748f"],
    },
  },
  {
    id: "rosepine-dawn",
    name: "Rosé Pine Dawn",
    light: true,
    pair: "rosepine",
    palette: {
      background: "#faf4ed",
      text: "#575279",
      subtext: "#797593",
      bar: "#f2e9e1",
      colors: ["#b4637a", "#ea9d34", "#d7827e", "#286983"],
    },
  },
]

/**
 * follows the os, picking the chosen light or dark theme
 */
export const SYSTEM_THEME = "system"

export const THEME_STORAGE_KEY = "takaweb-theme"

/**
 * the themes system mode uses for each os scheme
 */
export const SCHEME_THEMES = {
  light: { key: "takaweb-theme-light", fallback: "light" },
  dark: { key: "takaweb-theme-dark", fallback: "default" },
} as const

export type Scheme = keyof typeof SCHEME_THEMES

/**
 * the mode after picking a scheme's theme: unchanged, unless it forces the other scheme and would hide the pick
 *
 * @param preference current mode
 * @param scheme scheme the theme was picked for
 *
 * @returns {ThemeMode} mode to keep
 */
export const modeAfterPick = (preference: string, scheme: Scheme): ThemeMode =>
  preference === SYSTEM_THEME || preference === scheme ? preference : scheme

/**
 * the themes made for a scheme, in menu order
 *
 * @param scheme color scheme
 *
 * @returns {Theme[]} themes
 */
export const themesFor = (scheme: Scheme): Theme[] =>
  THEMES.filter((theme) => !!theme.light === (scheme === "light"))

/**
 * each theme's match in the other scheme, both ways
 *
 * @returns {Record<string, string>} theme id to its match
 */
export const themePairs = (): Record<string, string> =>
  Object.fromEntries(
    THEMES.flatMap((theme) =>
      theme.pair
        ? [
            [theme.id, theme.pair],
            [theme.pair, theme.id],
          ]
        : []
    )
  )

/**
 * what the stored preference can be: follow the os, or force a scheme
 */
export type ThemeMode = typeof SYSTEM_THEME | Scheme

/**
 * css variables for every theme, keyed off data-theme on the root
 *
 * @returns {string} css
 */
export function themeCss(): string {
  return THEMES.map(({ id, palette }) => {
    const [c1, c2, c3, c4] = palette.colors

    return `[data-theme="${id}"]{--tt-bg:${palette.background};--tt-text:${palette.text};--tt-sub:${palette.subtext};--tt-bar:${palette.bar};--tt-c1:${c1};--tt-c2:${c2};--tt-c3:${c3};--tt-c4:${c4}}`
  }).join("")
}

/**
 * resolves and applies the stored theme before first paint
 * kept dependency free since it is inlined into the head
 * a theme id left in the preference by older versions becomes that scheme's theme,
 * and a theme picked for the other scheme back when any could be moves to its match
 */
export const THEME_SCRIPT = `(() => {
  const light = ${JSON.stringify(themesFor("light").map((theme) => theme.id))};
  const known = ${JSON.stringify(THEMES.map((theme) => theme.id))};
  const pairs = ${JSON.stringify(themePairs())};
  const modes = ${JSON.stringify([SYSTEM_THEME, ...Object.keys(SCHEME_THEMES)])};
  const schemes = ${JSON.stringify(SCHEME_THEMES)};
  const media = matchMedia("(prefers-color-scheme: light)");
  const root = document.documentElement;
  const keys = ${JSON.stringify([THEME_STORAGE_KEY, ...Object.values(SCHEME_THEMES).map(({ key }) => key)])};
  const apply = () => {
    const get = (key) => {
      try { return localStorage.getItem(key); } catch { return null; }
    };
    const set = (key, value) => {
      try { localStorage.setItem(key, value); } catch {}
    };
    const read = (scheme) => {
      const { key, fallback } = schemes[scheme];
      const value = get(key);
      if (!known.includes(value)) return fallback;
      if (light.includes(value) === (scheme === "light")) return value;
      const match = pairs[value] ?? fallback;
      set(key, match);
      return match;
    };
    let preference = get(${JSON.stringify(THEME_STORAGE_KEY)});
    if (!modes.includes(preference) && known.includes(preference)) {
      const scheme = light.includes(preference) ? "light" : "dark";
      set(schemes[scheme].key, preference);
      set(${JSON.stringify(THEME_STORAGE_KEY)}, scheme);
      preference = scheme;
    }
    if (!modes.includes(preference)) preference = ${JSON.stringify(SYSTEM_THEME)};
    const lightTheme = read("light");
    const darkTheme = read("dark");
    const scheme = preference === ${JSON.stringify(SYSTEM_THEME)} ? (media.matches ? "light" : "dark") : preference;
    const theme = scheme === "light" ? lightTheme : darkTheme;
    const isLight = light.includes(theme);
    root.dataset.theme = theme;
    root.dataset.themePreference = preference;
    root.dataset.themeLight = lightTheme;
    root.dataset.themeDark = darkTheme;
    root.classList.toggle("dark", !isLight);
    root.style.colorScheme = isLight ? "light" : "dark";
  };
  apply();
  window.__takawebTheme = apply;
  media.addEventListener("change", apply);
  addEventListener("storage", (event) => keys.includes(event.key) && apply());
})();`
