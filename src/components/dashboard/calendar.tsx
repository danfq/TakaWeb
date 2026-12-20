import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import { cn } from "cn"
import { useLocale } from "@/components/dashboard/locale"
import { day } from "@/lib/stats/format"

const HOUR = 3600

/**
 * takatime's heatmap levels: none, up to 1h, up to 3h, more
 * its tui leans on glyph density, so here intensity is the primary colour's opacity
 */
const LEVELS = ["bg-muted", "bg-primary/30", "bg-primary/60", "bg-primary"]

/**
 * what each level means, shown on the legend
 */
const LEVEL_NAMES = ["No activity", "Up to 1h", "1h to 3h", "More than 3h"]

/**
 * smallest and largest day cell in px, below the smallest the graph scrolls sideways
 */
const MIN_CELL = 10
const MAX_CELL = 36

/**
 * weekday labels column in px
 */
const LABEL_WIDTH = 28

/**
 * month labels above and legend below the days in px
 */
const CHROME_HEIGHT = 52

/**
 * heat level for a day
 *
 * @param seconds coded time
 *
 * @returns {number} level index
 */
const level = (seconds: number): number =>
  seconds <= 0 ? 0 : seconds <= HOUR ? 1 : seconds <= 3 * HOUR ? 2 : 3

/**
 * keep a number within bounds
 *
 * @param value value
 * @param min lower bound
 * @param max upper bound
 *
 * @returns {number} bounded value
 */
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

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
 * watch an element's content box
 *
 * @param ref element
 *
 * @returns its size, null until measured
 */
function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return

    const observer = new ResizeObserver(([entry]) =>
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    )
    observer.observe(element)

    return () => observer.disconnect()
  }, [ref])

  return size
}

/**
 * the largest cells that fit both ways, gaps grow with them
 *
 * @param width available width in px
 * @param height available height in px
 * @param weeks columns to fit
 *
 * @returns cell and gap in px
 */
function fit(width: number, height: number, weeks: number) {
  // a cell and its gap, as wide as the space allows and as tall as seven rows allow
  const pitch = Math.min((width - LABEL_WIDTH) / weeks, (height - CHROME_HEIGHT) / 7)
  const gap = clamp(Math.round(pitch * 0.16), 2, 6)

  return { cell: clamp(Math.floor(pitch - gap), MIN_CELL, MAX_CELL), gap }
}

type CalendarProps = {
  start: string
  days: number[]
  hovered: string | null
  onHover: (key: string | null) => void
  // days become buttons when set
  onSelect?: (key: string) => void
  // day whose details are open
  selected?: string | null
  className?: string
}

/**
 * a year of daily activity, one column per week, like takatime's contribution graph
 * cells grow to fill the space, and the graph scrolls to the latest week once they cannot shrink further
 */
export default function Calendar({
  start,
  days,
  hovered,
  onHover,
  onSelect,
  selected = null,
  className,
}: CalendarProps) {
  const { locale } = useLocale()
  const ref = useRef<HTMLDivElement>(null)
  const size = useSize(ref)

  const weeks = Math.ceil(days.length / 7)
  const { cell, gap } = size ? fit(size.width, size.height, weeks) : { cell: MIN_CELL, gap: 3 }
  const font = clamp(Math.round(cell * 0.45), 10, 12)
  const columns = `${LABEL_WIDTH}px repeat(${weeks}, ${cell}px)`

  // the latest week is the one that matters, keep it in view when the graph overflows
  useLayoutEffect(() => {
    const element = ref.current
    if (element) element.scrollLeft = element.scrollWidth
  }, [cell, weeks])

  // label a week column when a month starts inside it
  const months: { column: number; label: string }[] = []
  for (let week = 0; week < weeks; week++) {
    for (let weekday = 0; weekday < 7; weekday++) {
      const key = addDays(start, week * 7 + weekday)

      if (key.endsWith("-01") && week * 7 + weekday < days.length) {
        months.push({
          column: week + 2,
          label: day(key, locale, { month: "short" }),
        })
      }
    }
  }

  return (
    <div
      ref={ref}
      className={cn("flex min-h-0 min-w-0 flex-1 scrollbar-thin overflow-auto", className)}
      onMouseLeave={() => onHover(null)}>
      {/* auto margins center it, and fall back to the start edge once it overflows */}
      <div className={cn("m-auto w-max", !size && "invisible")} style={{ fontSize: font }}>
        {/* months */}
        <div className="mb-1.5 grid" style={{ gridTemplateColumns: columns, columnGap: gap }}>
          {months.map((month) => (
            <span
              key={month.column}
              className="text-muted-foreground leading-none whitespace-nowrap"
              style={{ gridColumn: month.column, gridRow: 1 }}>
              {month.label}
            </span>
          ))}
        </div>

        <div
          className="grid grid-flow-col"
          style={{ gridTemplateColumns: columns, gridTemplateRows: `repeat(7, ${cell}px)`, gap }}>
          {/* weekdays */}
          {["", "Mon", "", "Wed", "", "Fri", ""].map((name, row) => (
            <span
              key={row}
              className="text-muted-foreground self-center leading-none"
              style={{ gridColumn: 1, gridRow: row + 1 }}>
              {name}
            </span>
          ))}

          {days.map((seconds, index) => {
            const key = addDays(start, index)

            const props = {
              className: cn(
                "transition-colors outline-none",
                LEVELS[level(seconds)],
                (hovered === key || selected === key) && "ring-foreground/60 ring-2"
              ),
              style: {
                gridColumn: Math.floor(index / 7) + 2,
                gridRow: (index % 7) + 1,
                borderRadius: clamp(Math.round(cell * 0.22), 2, 6),
              },
              onMouseEnter: () => onHover(key),
            }

            return onSelect ? (
              <button
                key={key}
                type="button"
                aria-label={day(key, locale, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
                aria-pressed={selected === key}
                onFocus={() => onHover(key)}
                onBlur={() => onHover(null)}
                onClick={() => onSelect(key)}
                {...props}
              />
            ) : (
              <span key={key} {...props} />
            )
          })}
        </div>

        {/* legend */}
        <div className="text-muted-foreground mt-3 flex items-center justify-end gap-1 text-[10px]">
          Less
          {LEVELS.map((color, index) => (
            <span key={color} title={LEVEL_NAMES[index]} className={cn("size-2.5 rounded-[3px]", color)} />
          ))}
          More
        </div>
      </div>
    </div>
  )
}
