import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { parseArgs } from "node:util"
import { PASSWORD_MAX, PASSWORD_MIN } from "@/lib/account"
import { createDeviceToken, listDevices, revokeAllDevices, revokeDevice } from "@/lib/server/auth/device"
import { hashPassword } from "@/lib/server/auth/password"
import { openDatabase, transaction } from "@/lib/server/schema"

/**
 * maintenance commands, run next to the server with the same TAKAWEB_DATA_DIR
 * the only way to recover a forgotten password or a lost authenticator, the web ui never offers one
 */

const USAGE = `Usage: takaweb <command> [options]

Commands:
  reset-password        Set a new admin password and sign out every session
  disable-2fa           Turn off two-factor authentication, for a lost authenticator
  token create <name>   Create a device token, for an editor sending logs through the bridge
  token create <name> --read
                        Create a read token, for an app following the live stats
  token list            List devices and when each last sent logs
  token revoke <name>   Revoke a device's token, it stops working right away
  token revoke --all    Revoke every device's token, for a lost device or session

Options:
  --stdin          Read the new password from the first line of stdin instead of prompting
  --all            With token revoke, revoke every device instead of one
  --read           With token create, make a read token instead of one that sends logs
  -h, --help       Show this help

The database is read from TAKAWEB_DATA_DIR (default: ./data).`

/**
 * print a message and exit with an error
 *
 * @param message what went wrong
 *
 * @returns {never} never
 */
function fail(message: string): never {
  console.error(`takaweb: ${message}`)
  process.exit(1)
}

/**
 * ask for a secret on the terminal without echoing it
 *
 * @param question prompt
 *
 * @returns {Promise<string>} answer
 */
function prompt(question: string): Promise<string> {
  const { stdin, stdout } = process

  stdout.write(question)
  stdin.setRawMode(true)
  stdin.setEncoding("utf8")
  stdin.resume()

  return new Promise((resolve, reject) => {
    let value = ""

    /**
     * stop listening and give the terminal back
     */
    const done = () => {
      stdin.off("data", onData)
      stdin.setRawMode(false)
      stdin.pause()
      stdout.write("\n")
    }

    /**
     * collect typed characters until enter
     *
     * @param chunk typed text
     */
    const onData = (chunk: string) => {
      for (const char of chunk) {
        // enter or ctrl+d
        if (char === "\r" || char === "\n" || char === "\u0004") {
          done()
          return resolve(value)
        }

        // ctrl+c
        if (char === "\u0003") {
          done()
          return reject(new Error("cancelled"))
        }

        // backspace
        if (char === "\u007f" || char === "\b") value = [...value].slice(0, -1).join("")
        else value += char
      }
    }

    stdin.on("data", onData)
  })
}

/**
 * read the first line of stdin
 *
 * @returns {Promise<string>} line
 */
async function readLine(): Promise<string> {
  let input = ""

  for await (const chunk of process.stdin) {
    input += chunk
    if (input.includes("\n")) break
  }

  return input.split(/\r?\n/)[0]
}

/**
 * get the new password, prompting twice on a terminal
 *
 * @param stdin read it from stdin instead
 *
 * @returns {Promise<string>} password
 */
async function newPassword(stdin: boolean): Promise<string> {
  if (stdin || !process.stdin.isTTY) return readLine()

  const password = await prompt("New password: ")
  const confirm = await prompt("Confirm password: ")

  if (password !== confirm) fail("passwords do not match")

  return password
}

/**
 * open the server's database
 *
 * @returns {DatabaseSync} database
 */
function openServerDatabase(): DatabaseSync {
  const file = join(resolve(process.env.TAKAWEB_DATA_DIR || "data"), "takaweb.db")

  if (!existsSync(file)) fail(`no database at ${file}, check TAKAWEB_DATA_DIR`)

  return openDatabase(file)
}

/**
 * open the server's database and find the admin
 *
 * @returns {{ database: DatabaseSync; admin: { id: number } }} database and admin
 */
function openAdmin(): { database: DatabaseSync; admin: { id: number } } {
  const database = openServerDatabase()
  const admin = database.prepare("SELECT id FROM user WHERE username = 'admin'").get() as
    { id: number } | undefined

  if (!admin) fail("no admin account yet, finish the setup in the browser instead")

  return { database, admin }
}

/**
 * set a new admin password and sign out every session
 *
 * @param stdin read the password from stdin
 */
async function resetPassword(stdin: boolean) {
  const { database, admin } = openAdmin()

  const password = await newPassword(stdin).catch(() => fail("cancelled"))

  // same rules as the browser
  if (password.length < PASSWORD_MIN) fail(`use at least ${PASSWORD_MIN} characters`)
  if (password.length > PASSWORD_MAX) fail(`use at most ${PASSWORD_MAX} characters`)

  const hash = await hashPassword(password)

  const sessions = transaction(database, () => {
    database.prepare("UPDATE user SET password_hash = ? WHERE id = ?").run(hash, admin.id)

    return Number(database.prepare("DELETE FROM session WHERE user_id = ?").run(admin.id).changes)
  })

  database.close()

  console.log(`Password reset. ${sessions} session${sessions === 1 ? "" : "s"} signed out.`)
}

/**
 * turn off two-factor authentication, sessions stay signed in
 */
function disableTwoFactor() {
  const { database, admin } = openAdmin()

  const { changes } = database
    .prepare("UPDATE user SET totp_secret = NULL, totp_step = 0 WHERE id = ? AND totp_secret IS NOT NULL")
    .run(admin.id)

  database.close()

  console.log(
    changes
      ? "Two-factor authentication is off. Sign in with your password and set it up again from Settings."
      : "Two-factor authentication was already off."
  )
}

/**
 * a date for the device list
 *
 * @param time epoch ms, null for never
 *
 * @returns {string} date
 */
const when = (time: number | null): string =>
  time === null ? "never" : new Date(time).toISOString().replace("T", " ").slice(0, 16)

/**
 * manage device tokens
 *
 * @param action create, list or revoke
 * @param name device name, for create and revoke
 * @param all revoke every device instead of one
 * @param read create a read token instead of an ingest one
 */
function deviceToken(action: string | undefined, name: string | undefined, all: boolean, read: boolean) {
  const database = openServerDatabase()

  try {
    switch (action) {
      case "create": {
        if (!name) fail("name the device, e.g. takaweb token create laptop")

        let token: string

        try {
          token = createDeviceToken(database, name, read ? "read" : "ingest")
        } catch (error) {
          fail((error as Error).message)
        }

        console.log(`Token for ${name.trim()}, shown only once:\n\n  ${token}\n`)
        console.log(
          read
            ? "Paste it into the app along with your TakaWeb address. It can follow the live stats and nothing else."
            : "Set it as TAKAWEB_TOKEN in ~/.takatime.json on that device, along with TAKAWEB_URL."
        )
        break
      }

      case "list": {
        const devices = listDevices(database)

        if (!devices.length) {
          console.log("No devices yet, create one with: takaweb token create <name>")
          break
        }

        const width = Math.max(6, ...devices.map((device) => device.name.length))
        console.log(`${"DEVICE".padEnd(width)}  SCOPE   CREATED (UTC)     LAST USED (UTC)`)

        for (const device of devices) {
          console.log(
            `${device.name.padEnd(width)}  ${device.scope.padEnd(6)}  ${when(device.createdAt)}  ${when(device.lastUsedAt)}`
          )
        }

        break
      }

      case "revoke":
        if (all) {
          if (name) fail("give a name or --all, not both")

          const revoked = revokeAllDevices(database)

          console.log(
            revoked
              ? `Revoked ${revoked} device${revoked === 1 ? "" : "s"}. None of them can send logs anymore.`
              : "No devices to revoke."
          )
          break
        }

        if (!name) fail("name the device to revoke, or use --all, see takaweb token list")
        if (!revokeDevice(database, name)) fail(`no device named ${name.trim()}, see takaweb token list`)

        console.log(`Revoked ${name.trim()}. It can no longer send logs.`)
        break

      default:
        fail("use takaweb token create <name>, token list or token revoke <name>")
    }
  } finally {
    database.close()
  }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    stdin: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    read: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
})

const [command] = positionals

if (values.help || !command) {
  console.log(USAGE)
  process.exit(values.help ? 0 : 1)
}

switch (command) {
  case "reset-password":
    await resetPassword(values.stdin)
    break
  case "disable-2fa":
    disableTwoFactor()
    break
  case "token":
    deviceToken(positionals[1], positionals.slice(2).join(" ") || undefined, values.all, values.read)
    break
  default:
    fail(`unknown command ${command}, see takaweb --help`)
}
