import { describe, expect, test } from "vitest"
import { dayPeriod, isMonth, monthPeriod, samePeriod, shiftPeriod } from "@/lib/stats/period"

describe("monthPeriod", () => {
  test("covers the whole month, leap years included", () => {
    expect(monthPeriod("2024-02")).toEqual({ from: "2024-02-01", to: "2024-02-29" })
    expect(monthPeriod("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" })
  })

  test("is recognised as a month, partial spans are not", () => {
    expect(isMonth(monthPeriod("2026-11"))).toBe(true)
    expect(isMonth({ from: "2026-11-02", to: "2026-11-30" })).toBe(false)
  })
})

describe("shiftPeriod", () => {
  test("steps a day across month and year edges", () => {
    expect(shiftPeriod(dayPeriod("2026-12-31"), 1)).toEqual(dayPeriod("2027-01-01"))
    expect(shiftPeriod(dayPeriod("2026-03-01"), -1)).toEqual(dayPeriod("2026-02-28"))
  })

  test("steps a month to the whole next or previous month", () => {
    expect(shiftPeriod(monthPeriod("2026-01"), -1)).toEqual(monthPeriod("2025-12"))
    expect(shiftPeriod(monthPeriod("2024-01"), 1)).toEqual(monthPeriod("2024-02"))
  })

  test("steps any other span by its length", () => {
    expect(shiftPeriod({ from: "2026-12-14", to: "2026-12-20" }, -1)).toEqual({
      from: "2026-12-07",
      to: "2026-12-13",
    })
  })

  test("steps back and forth to the same period", () => {
    const period = { from: "2026-10-30", to: "2026-11-02" }
    expect(samePeriod(shiftPeriod(shiftPeriod(period, 1), -1), period)).toBe(true)
  })
})
