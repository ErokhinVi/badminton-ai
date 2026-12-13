export type XY = [number, number]
export type User = {
  email: string
  name: string
  photo: string
  hand: number
  solo: boolean
  partners: string
  level: number
  consent: boolean
}
export type Config = {
  title: string
  date: string
  at: number
  automatic?: boolean
  boxes?: [number, number, number, number][]
  corners: XY[]
  players: XY[]
  me: number | null
  mate: number | null
  opponents: string[]
}
export type Rally = {
  autoHits?: boolean
  start: number
  end: number
  win: boolean | null
  serve: boolean | null
  mine: boolean | null
  hits: number | null
  game: number
}
export type Summary = {
  count: number
  labelled: number
  won: number
  scores: { game: number; score: number[] }[]
  avg: number | null
  avgSeconds?: number | null
  visits: number[]
  ends: (number | null)[]
  front: number
  side: number
  rearLost: number
  mappedLost: number
}
export type Foot = [number, number, number, number, number | null, number | null, number]
export type Point = [number, number, number, number]
export type Advice = {
  source: string
  items: { title: string; fact: string; exercise: string; ids: number[] }[]
}
export type ReportData = {
  silent?: boolean
  edited?: boolean
  viewports?: [number, number, number][]
  revision?: string
  advice?: Advice
  players: Foot[]
  projections?: [number, number, number, number, number, number, number, number, number][]
  shuttle: Point[]
  events: [number, number | null][]
  rallies: Rally[]
  summary: Summary
  me: number | null
  mate: number | null
}
export type Game = {
  revision?: string | null
  shared?: number
  repeated?: number
  id: string
  title: string
  date: string
  duration: number
  status: "preparing" | "draft" | "queued" | "processing" | "ready" | "error"
  stage: string
  progress: number
  error?: string | null
  config?: Config | null
  summary?: Summary | null
  report?: ReportData | null
}
export const today = (days = 0) => {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-")
}
export const dateLabel = (date: string, year = false) =>
  new Date(date + "T12:00").toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    year: year ? "numeric" : undefined,
  })
export const stamp = (n: number) =>
  [Math.floor(n / 60), Math.floor(n % 60)].map((x) => String(x).padStart(2, "0")).join(":")
// A sub-second selection should never read "00:00–00:00".
export function timeRange(start: number, end: number) {
  const digits = end - start >= 1 ? 0 : Math.floor(start * 10) === Math.floor(end * 10) ? 2 : 1
  const label = (n: number) => {
    if (!digits) return stamp(n)
    const parts = 10 ** digits
    return stamp(n) + "," + String(Math.floor(n * parts) % parts).padStart(digits, "0")
  }
  return label(start) + "–" + label(end)
}
export const pct = (n: number, d: number) => (d ? Math.round((n * 100) / d) + "%" : "Нет данных")
export const format = (m: Game) =>
  m.config?.players.length === 2 ? "Одиночка" : m.config?.players.length === 4 ? "Пара" : ""
export const matchInfo = (m: Game) =>
  [!m.title.includes(m.date.split("-").reverse().join(".")) && dateLabel(m.date, true), format(m)]
    .filter(Boolean)
    .join(" / ")
export const matchURL = (id: string) => "/app/match/local/?id=" + encodeURIComponent(id)
export const working = (m: Game) => ["processing", "queued", "preparing"].includes(m.status)
export const score = (s: Summary) => s.scores.map((g) => g.score.join(" : ")).join("  /  ")
export function lower<T extends [number, ...unknown[]]>(a: T[], n: number) {
  let i = 0,
    j = a.length
  while (i < j) {
    const k = (i + j) >> 1
    if (a[k][0] < n) i = k + 1
    else j = k
  }
  return i
}
export function slice<T extends [number, ...unknown[]]>(a: T[], from: number, to: number) {
  return a.slice(lower(a, from), lower(a, to))
}
export function trail(points: Point[], time: number, from: number, to: number) {
  if (time < from || time >= to) return []
  const i = lower(points, time + 0.0001) - 1
  if (i < 0 || points[i][0] < from || time - points[i][0] >= 1 / 30 - 0.0001) return []
  let j = i
  while (j > 0) {
    const [t, x, y] = points[j],
      [prev, a, b] = points[j - 1]
    if (prev < from || prev < time - 0.32 || t - prev > 0.034 || Math.hypot(x - a, y - b) > 3 * (t - prev))
      break
    j--
  }
  return points.slice(j, i + 1)
}
export function zone(p: Foot) {
  const x = p[4],
    y = p[5]
  if (x === null || y === null || x < 0 || x > 1 || y < 0 || y > 1) return -1
  return Math.min(1, Math.floor(x * 2)) + 2 * Math.min(5, Math.floor(y * 6))
}
export const emptyRally = (start: number, end: number, game = 1): Rally => ({
  start,
  end,
  game,
  autoHits: true,
  win: null,
  mine: null,
  serve: null,
  hits: null,
})

// Propose a short clip at the playhead. If that moment is already covered,
// start in the next available gap instead of jumping to the opening credits.
export function suggestInterval(rows: Rally[], duration: number, cursor: number) {
  const t = Number.isFinite(cursor) ? Math.min(duration, Math.max(0, cursor)) : 0
  let fallback: Rally | null = null
  for (let i = 0; i <= rows.length; i++) {
    const prev = rows[i - 1],
      next = rows[i]
    const start = prev?.end ?? 0,
      end = next?.start ?? duration
    if (end - start < 1 / 30) continue
    const game = prev?.game ?? next?.game ?? 1
    const here = Math.max(start, Math.round(t * 1000) / 1000)
    if (end - here >= 1 / 30) return emptyRally(here, Math.min(end, +(here + 8).toFixed(3)), game)
    fallback = emptyRally(Math.max(start, +(end - 8).toFixed(3)), end, game)
  }
  return fallback
}
