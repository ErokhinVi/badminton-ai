import type { Game, Rally, ReportData } from "./game"
import { relevantReview } from "./coaching"

const reasons = {
  net: "В сетку",
  wide: "Аут за боковую",
  long: "Аут за заднюю",
  miss: "Срыв удара",
  serve: "Ошибка на подаче",
}
type Reason = keyof typeof reasons
export const phases = [
  { id: "mine", label: "Моя подача" },
  { id: "serve", label: "Наша подача" },
  { id: "return", label: "Приём" },
] as const
export type Phase = (typeof phases)[number]["id"]

export function personalErrors(games: Game[]) {
  return (Object.keys(reasons) as Reason[])
    .map((reason) => {
      const matches = games
        .flatMap((game) => {
          const n = game.summary?.errors?.[reason]
          return n && n > 0 ? [{ game, n }] : []
        })
        .reverse()
      const total = matches.reduce((sum, item) => sum + item.n, 0)
      return { reason, label: reasons[reason], total, matches }
    })
    .filter((v) => v.total)
    .sort((a, b) => b.total - a.total)
}

export function winCount(games: Game[], field: Phase) {
  return games.reduce<[number, number]>(
    (a, game) => {
      const pair = game.summary?.[field]
      return pair ? [a[0] + pair[0], a[1] + pair[1]] : a
    },
    [0, 0],
  )
}

function inPhase(row: Rally, id: Phase) {
  if (row.win === null) return false
  if (id === "mine") return row.serve && row.mine
  return row.serve === (id === "serve")
}

// A link from Progress is a filter, not a stored set of row numbers. It should
// still work after an outcome edit, an identity change or a new analysis.
export function matchSelection(hash: string, data: ReportData) {
  const match = /^#(loss|phase)-([a-z]+)(?:-([1-9]\d{0,3}))?$/.exec(hash)
  if (!match || data.me == null) return
  const [, kind, slug, index] = match
  const phase = phases.find((p) => p.id === slug)
  const reason = Object.hasOwn(reasons, slug) ? (slug as Reason) : undefined
  const label = kind === "loss" ? reason && reasons[reason] : phase?.label
  if (!label) return
  const ids = data.rallies.flatMap((row, i) => {
    if (kind === "phase") return phase && inPhase(row, phase.id) ? [i] : []
    if (row.win !== false) return []
    const review = relevantReview(row, data.me)
    return review && review.player === data.me && review.reason === reason ? [i] : []
  })
  if (!ids.length) return
  const first = Number(index) - 1
  return { ids, label, slug: kind + "-" + slug, first: ids.includes(first) ? first : undefined }
}
