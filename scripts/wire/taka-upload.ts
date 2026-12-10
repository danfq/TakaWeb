import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

/**
 * the takatime release recorded against, the one editor plugins currently pin
 */
export const VERSION = "v2.3.1"

/**
 * platforms with upstream release builds, windows arm64 runs the amd64 build through emulation
 */
const TARGETS: Record<string, string> = {
  "linux-x64": "linux-amd64",
  "darwin-x64": "darwin-amd64",
  "darwin-arm64": "darwin-arm64",
  "win32-x64": "windows-amd64",
  "win32-arm64": "windows-amd64",
}

const EXT = process.platform === "win32" ? ".exe" : ""

/**
 * where downloaded binaries are kept, ignored by git along with the rest of node_modules
 */
const CACHE = join(process.cwd(), "node_modules", ".cache", "takaweb-wire")

const NAME = `taka-upload-${VERSION}${EXT}`

/**
 * find an existing `taka-upload`
 *
 * checks TAKA_UPLOAD, then the copy takatime plugins share, then the cache
 *
 * @returns {string | null} binary path, null when there is none
 */
export function findTakaUpload(): string | null {
  const candidates = [process.env.TAKA_UPLOAD, join(homedir(), ".takatime", "bin", NAME), join(CACHE, NAME)]

  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null
}

/**
 * find `taka-upload`, downloading the pinned release when there is none yet
 *
 * @throws on unsupported platforms or failed downloads
 * @returns {Promise<string>} binary path
 */
export async function takaUpload(): Promise<string> {
  const found = findTakaUpload()
  if (found) return found

  const platform = `${process.platform}-${process.arch}`
  const target = TARGETS[platform]
  if (!target) throw new Error(`no taka-upload build for ${platform}, set TAKA_UPLOAD`)

  const url = `https://github.com/Rtarun3606k/TakaTime/releases/download/${VERSION}/taka-upload-${target}${EXT}`
  const dest = join(CACHE, NAME)
  const tmp = `${dest}.${process.pid}.tmp`

  console.log(`downloading ${url}`)
  await mkdir(CACHE, { recursive: true })

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new Error(`download failed (HTTP ${response.status})`)

    await writeFile(tmp, Buffer.from(await response.arrayBuffer()))
    if (process.platform !== "win32") await chmod(tmp, 0o755)
    await rename(tmp, dest)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }

  return dest
}

/**
 * one `taka-upload` run
 */
export type Upload = {
  uri: string
  file: string
  project: string
  duration: number
  editor: string
}

/**
 * run `taka-upload` once, like an editor plugin does
 *
 * @param binary binary path
 * @param home home directory, holding its offline queue and debug log
 * @param upload arguments
 *
 * @returns {Promise<number>} exit code
 */
export function runUpload(binary: string, home: string, upload: Upload): Promise<number> {
  const args = [
    "-file",
    upload.file,
    "-project",
    upload.project,
    "-uri",
    upload.uri,
    "-duration",
    String(upload.duration),
    "-editor",
    upload.editor,
  ]

  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: "inherit",
    })

    child.on("error", reject)
    child.on("exit", (code) => resolve(code ?? 1))
  })
}
