import type { PeriodRange } from "@/lib/stats/types"

/**
 * a single day
 *
 * @param key YYYY-MM-DD
 *
 * @returns {PeriodRange} period
 */
export const dayPeriod = (key: string): PeriodRange => ({ from: key, to: key })

/**
 * a whole calendar month
 *
 * @param month YYYY-MM
 *
 * @returns {PeriodRange} period
 */
export function monthPeriod(month: string): PeriodRange {
  const [year, index] = month.split("-").map(Number)
  const last = new Date(Date.UTC(year, index, 0)).getUTCDate()

  return {
    from: `${month}-01`,
    to: `${month}-${String(last).padStart(2, "0")}`,
  }
}

/**
 * whether a period is exactly one calendar month
 *
 * @param period period
 *
 * @returns {boolean} whether it is a whole month
 */
export const isMonth = (period: PeriodRange): boolean =>
  monthPeriod(period.from.slice(0, 7)).to === period.to && period.from.endsWith("-01")

/**
 * shift a day key
 *
 * @param key YYYY-MM-DD
 * @param offset days to add
 *
 * @returns {string} shifted key
 */
function addDays(key: string, offset: number): string {
  const date = new Date(`${key}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offset)

  return date.toISOString().slice(0, 10)
}

/**
 * the period right before or after, months step by month and any other span by its length
 *
 * @param period period
 * @param step -1 for the one before, 1 for the one after
 *
 * @returns {PeriodRange} shifted period
 */
export function shiftPeriod(period: PeriodRange, step: -1 | 1): PeriodRange {
  if (isMonth(period)) {
    const date = new Date(`${period.from}T00:00:00Z`)
    date.setUTCMonth(date.getUTCMonth() + step)

    return monthPeriod(date.toISOString().slice(0, 7))
  }

  const length = Math.round((Date.parse(period.to) - Date.parse(period.from)) / 86_400_000) + 1

  return {
    from: addDays(period.from, step * length),
    to: addDays(period.to, step * length),
  }
}

/**
 * whether two periods cover the same days
 *
 * @param a first period
 * @param b second period
 *
 * @returns {boolean} whether they match
 */
export const samePeriod = (a: PeriodRange | null | undefined, b: PeriodRange | null | undefined): boolean =>
  !!a && !!b && a.from === b.from && a.to === b.to
