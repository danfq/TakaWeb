/**
 * sends import batches from a worker, waiting out rate limits and brief outages
 */

/**
 * longest wait between attempts when the server is busy or unreachable
 */
const MAX_BACKOFF = 30_000

/**
 * how often a batch is retried before the import gives up
 */
const MAX_ATTEMPTS = 8

/**
 * a failure worth telling the user about as is
 */
export class ImportFailure extends Error {}

/**
 * wait a while
 *
 * @param ms delay
 *
 * @returns {Promise<void>} resolves after the delay
 */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * send one batch
 *
 * @param endpoint import route
 * @param body batch
 *
 * @throws {ImportFailure} once retrying will not help
 * @returns {Promise<T>} what the server made of it
 */
export async function sendBatch<T>(endpoint: string, body: unknown): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let response: Response | null = null

    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    } catch {
      // unreachable, retried below
    }

    if (response?.ok) return response.json()

    if (response?.status === 401) throw new ImportFailure("Your session ended, sign in again")

    // anything but a busy or unreachable server will not get better by retrying
    const retryable = !response || response.status === 429 || response.status >= 500

    if (!retryable || attempt === MAX_ATTEMPTS) {
      const answer = await response?.json().catch(() => null)

      throw new ImportFailure(
        (answer as { error?: string } | null)?.error ??
          (response ? `TakaWeb answered with an error (${response.status})` : "Could not reach TakaWeb")
      )
    }

    const after = Number(response?.headers.get("Retry-After"))
    const backoff = Math.min(MAX_BACKOFF, 500 * 2 ** attempt)

    await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : backoff)
  }
}
