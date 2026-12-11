import { MongoClient, type Collection, type Document } from "mongodb"
import { MONGO_URI, MONGO_WRITER_URI } from "astro:env/server"

/**
 * takatime always writes here, regardless of the uri path
 */
const DATABASE = "takatime"
const COLLECTION = "logs"

// reuse the clients across dev reloads
const globals = globalThis as typeof globalThis & {
  __takawebMongo?: MongoClient
  __takawebMongoWriter?: MongoClient
}

/**
 * whether a takatime mongo is configured
 *
 * @returns {boolean} whether MONGO_URI is set
 */
export const hasMongo = (): boolean => !!MONGO_URI

/**
 * whether a writer uri is usable, one with a user but an empty password means the bridge is off
 * compose always passes one, built from MONGO_WRITER_PASSWORD even while that is empty
 *
 * @param uri writer connection string
 *
 * @returns {boolean} whether it is set and has a password
 */
export const isWriterUri = (uri: string | undefined): boolean =>
  !!uri && !/^mongodb(\+srv)?:\/\/[^:@/]+:@/.test(uri.trim())

/**
 * whether takaweb may write logs, which only the bridge does
 *
 * @returns {boolean} whether MONGO_WRITER_URI is set, with a password
 */
export const hasWriter = (): boolean => isWriterUri(MONGO_WRITER_URI)

/**
 * get the shared mongo client, connecting lazily on first use
 *
 * @returns {MongoClient} client
 */
function client(): MongoClient {
  if (!MONGO_URI) throw new Error("MONGO_URI is not set")

  return (globals.__takawebMongo ??= new MongoClient(MONGO_URI, {
    appName: "takaweb",
    serverSelectionTimeoutMS: 5000,
  }))
}

/**
 * get the writer client, kept apart so everything else stays read-only
 *
 * @returns {MongoClient} client
 */
function writer(): MongoClient {
  if (!MONGO_WRITER_URI) throw new Error("MONGO_WRITER_URI is not set")

  return (globals.__takawebMongoWriter ??= new MongoClient(MONGO_WRITER_URI, {
    appName: "takaweb-ingest",
    serverSelectionTimeoutMS: 5000,
  }))
}

/**
 * get the takatime logs collection
 *
 * @returns {Collection<Document>} logs
 */
export const logs = (): Collection<Document> => client().db(DATABASE).collection(COLLECTION)

/**
 * get the takatime logs collection as the writer, it may only find and insert logs
 *
 * @returns {Collection<Document>} logs
 */
export const writableLogs = (): Collection<Document> => writer().db(DATABASE).collection(COLLECTION)

/**
 * close the clients, for shutdown
 *
 * @returns {Promise<void>} resolves once closed
 */
export async function closeMongo(): Promise<void> {
  const current = [globals.__takawebMongo, globals.__takawebMongoWriter]

  delete globals.__takawebMongo
  delete globals.__takawebMongoWriter

  await Promise.all(current.map((client) => client?.close()))
}
