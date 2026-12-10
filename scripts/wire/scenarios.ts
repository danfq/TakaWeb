import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { MongoClient, type Document } from "mongodb"
import { command, decode, type Packet } from "../dev/gateway/decode"
import { RecordingProxy, type Recorded, type Side } from "./proxy"
import { runUpload, takaUpload, VERSION } from "./taka-upload"

/**
 * runs `taka-upload` through typical cases against a throwaway mongo and saves the traffic to tests/fixtures/wire
 * the mongo comes from `just wire-record`, a standalone mongo:8 on 127.0.0.1:27018 with root user recorder
 */

const MONGO = { host: "127.0.0.1", port: 27018 }
const ROOT = { user: "recorder", password: "recorder" }

/**
 * a user that may only read, to record a rejected insert
 */
const READER = { user: "reader", password: "reader" }

const FIXTURES = join(process.cwd(), "tests", "fixtures", "wire")

/**
 * nothing listens here, uploads fail fast and stay queued
 */
const UNREACHABLE = "mongodb://127.0.0.1:1/?directConnection=true&serverSelectionTimeoutMS=200"

/**
 * temp dirs to remove once done
 */
const roots: string[] = []

/**
 * a recorded message as saved, decoded summary first so fixtures read top to bottom
 */
type SavedMessage = { connection: number; from: Side; summary: string; data: string }

/**
 * one recorded `taka-upload` run
 */
type SavedRun = {
  description: string
  user: string
  exitCode: number
  // entries left in its offline queue afterwards
  queued: number
  // logs in mongo afterwards
  stored: number
  messages: SavedMessage[]
}

/**
 * a fixture file
 */
type Fixture = { scenario: string; description: string; takaUpload: string; runs: SavedRun[] }

/**
 * what a scenario works with
 */
type Context = {
  proxy: RecordingProxy
  port: number
  binary: string
  mongo: MongoClient
}

/**
 * a case to record
 */
type Scenario = { name: string; description: string; run: (context: Context) => Promise<SavedRun[]> }

/**
 * a short, readable line for a message
 *
 * @param from sending side
 * @param packet decoded message
 *
 * @returns {string} summary
 */
function summarize(from: Side, { message }: Packet): string {
  switch (message.op) {
    case "query":
      return `query ${message.collection} ${Object.keys(message.query)[0]}`

    case "reply":
      return `reply ${outcome(message.documents[0] ?? {})}`

    case "msg": {
      const flags = message.flags ? ` flags ${message.flags}` : ""
      if (from === "server") return `msg ${outcome(command(message))}${flags}`

      const body = command(message)
      const name = Object.keys(body)[0]!
      const sequences = message.sections
        .filter((section) => section.kind === 1)
        .map((section) => ` ${section.identifier}[${section.documents.length}]`)
        .join("")

      // commands on a collection name it, the rest carry a placeholder like 1
      const target = typeof body[name] === "string" ? `${body.$db}.${body[name]}` : body.$db

      return `msg ${name} ${target}${sequences}${flags}`
    }

    case "unknown":
      return `unknown opcode`
  }
}

/**
 * how a reply went
 *
 * @param reply reply document
 *
 * @returns {string} outcome
 */
function outcome(reply: Document): string {
  if (!reply.ok) return `error ${reply.codeName ?? reply.code}`
  if (reply.writeErrors?.length)
    return `ok, n ${reply.n}, write errors ${reply.writeErrors.map((error: Document) => error.code).join(" ")}`
  if (typeof reply.n === "number") return `ok, n ${reply.n}`

  return "ok"
}

/**
 * a fresh home with an empty offline queue, and a project to upload from
 *
 * @returns {{ home: string; file: string }} paths
 */
function workspace(): { home: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), "takaweb-wire-"))
  const home = join(root, "home")
  const project = join(root, "wire")

  roots.push(root)
  mkdirSync(home)
  mkdirSync(join(project, "src"), { recursive: true })
  writeFileSync(join(project, "src", "index.ts"), "export const answer: number = 42\n")

  // taka-upload reads the branch from git, which only names it once there is a commit
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project })
  git("init", "--quiet", "--initial-branch", "main")
  git(
    "-c",
    "user.name=wire",
    "-c",
    "user.email=wire@localhost",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "init"
  )

  return { home, file: join(project, "src", "index.ts") }
}

/**
 * entries left in an offline queue
 *
 * @param home home the queue lives in
 *
 * @returns {number} count
 */
function queued(home: string): number {
  const database = new DatabaseSync(join(home, ".takatime", "taka.db"))

  try {
    return Number(
      (database.prepare("SELECT count(*) AS count FROM offline_logs").get() as { count: number }).count
    )
  } finally {
    database.close()
  }
}

/**
 * connection string through the proxy
 *
 * @param port proxy port
 * @param credentials user to sign in as
 *
 * @returns {string} uri
 */
const proxied = (port: number, { user, password }: { user: string; password: string }): string =>
  `mongodb://${user}:${password}@127.0.0.1:${port}/?authSource=admin&directConnection=true`

/**
 * run `taka-upload` once through the proxy and keep what it sent
 *
 * @param context scenario context
 * @param home home holding its queue
 * @param file file the time belongs to
 * @param credentials user to sign in as
 * @param description what this run shows
 *
 * @returns {Promise<SavedRun>} recorded run
 */
async function recorded(
  context: Context,
  home: string,
  file: string,
  credentials: { user: string; password: string },
  description: string
): Promise<SavedRun> {
  const exitCode = await runUpload(context.binary, home, {
    uri: proxied(context.port, credentials),
    file,
    project: "wire",
    duration: 30,
    editor: "Zed",
  })

  const messages = await context.proxy.take()

  return {
    description,
    user: credentials.user,
    exitCode,
    queued: queued(home),
    stored: await context.mongo.db("takatime").collection("logs").countDocuments(),
    messages: messages.map(save),
  }
}

/**
 * queue an upload without reaching any server
 *
 * @param context scenario context
 * @param home home holding its queue
 * @param file file the time belongs to
 */
async function offline(context: Context, home: string, file: string) {
  await runUpload(context.binary, home, {
    uri: UNREACHABLE,
    file,
    project: "wire",
    duration: 30,
    editor: "Zed",
  })
}

/**
 * a recorded message as saved
 *
 * @param recorded message
 *
 * @returns {SavedMessage} saved message
 */
function save({ connection, from, bytes }: Recorded): SavedMessage {
  return {
    connection,
    from,
    summary: summarize(from, decode(bytes)),
    data: Buffer.from(bytes).toString("base64"),
  }
}

const SCENARIOS: Scenario[] = [
  {
    name: "upload",
    description: "One upload into an empty database, so the logs collection does not exist yet.",
    run: async (context) => {
      const { home, file } = workspace()

      return [await recorded(context, home, file, ROOT, "Uploads one entry.")]
    },
  },
  {
    name: "queue",
    description:
      "Three uploads while the server is unreachable, then one that reaches it and drains the queue.",
    run: async (context) => {
      const { home, file } = workspace()
      for (let index = 0; index < 3; index++) await offline(context, home, file)

      return [
        await recorded(
          context,
          home,
          file,
          ROOT,
          "Sends the three queued entries and its own in one insert."
        ),
      ]
    },
  },
  {
    name: "batches",
    description: "More than 50 queued entries, which drain in batches of 50, each over its own client.",
    run: async (context) => {
      const { home, file } = workspace()
      await offline(context, home, file)

      // copies of the queued entry, a minute apart, instead of 50 more slow offline runs
      const database = new DatabaseSync(join(home, ".takatime", "taka.db"))
      const { data } = database.prepare("SELECT data FROM offline_logs LIMIT 1").get() as { data: string }
      const entry = JSON.parse(data) as { TimeStamp: string }
      const insert = database.prepare("INSERT INTO offline_logs (data) VALUES (?)")

      for (let index = 1; index <= 50; index++) {
        const time = new Date(Date.parse(entry.TimeStamp) - index * 60_000).toISOString()
        insert.run(JSON.stringify({ ...entry, TimeStamp: time }))
      }

      database.close()

      return [
        await recorded(context, home, file, ROOT, "Sends 52 entries as a batch of 50, then a batch of 2."),
      ]
    },
  },
  {
    name: "rejected",
    description: "An insert the server refuses keeps the entry queued, and the next run sends it again.",
    run: async (context) => {
      const { home, file } = workspace()

      await context.mongo.db("admin").command({
        createUser: READER.user,
        pwd: READER.password,
        roles: [{ role: "read", db: "takatime" }],
      })

      return [
        await recorded(
          context,
          home,
          file,
          READER,
          "Signs in as a read-only user, so the insert is refused."
        ),
        await recorded(
          context,
          home,
          file,
          ROOT,
          "Signs in as a writer and sends the kept entry along with its own."
        ),
      ]
    },
  },
]

/**
 * wipe what a scenario left behind in mongo
 *
 * @param mongo client
 */
async function reset(mongo: MongoClient) {
  await mongo.db("takatime").dropDatabase()

  const { users } = await mongo.db("admin").command({ usersInfo: READER.user })
  if (users.length) await mongo.db("admin").command({ dropUser: READER.user })
}

const binary = await takaUpload()
const mongo = new MongoClient(
  `mongodb://${ROOT.user}:${ROOT.password}@${MONGO.host}:${MONGO.port}/?authSource=admin&directConnection=true`,
  { serverSelectionTimeoutMS: 10_000 }
)
const proxy = new RecordingProxy(MONGO)

try {
  const port = await proxy.listen()
  await mongo.db("admin").command({ ping: 1 })
  mkdirSync(FIXTURES, { recursive: true })

  // only these scenarios when names are given
  const only = process.argv.slice(2)

  for (const scenario of SCENARIOS.filter(({ name }) => !only.length || only.includes(name))) {
    console.log(`recording ${scenario.name}`)
    await reset(mongo)

    const runs = await scenario.run({ proxy, port, binary, mongo })
    const fixture: Fixture = {
      scenario: scenario.name,
      description: scenario.description,
      takaUpload: VERSION,
      runs,
    }

    writeFileSync(join(FIXTURES, `${scenario.name}.json`), `${JSON.stringify(fixture, null, 2)}\n`)

    for (const run of runs) {
      console.log(`  ${run.description} exit ${run.exitCode}, queued ${run.queued}, stored ${run.stored}`)
    }
  }
} finally {
  await proxy.close()
  await mongo.close()
  for (const root of roots) rmSync(root, { recursive: true, force: true })
}
