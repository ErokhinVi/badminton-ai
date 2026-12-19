import { inPlay, slice, zone, type ReportData, type Rally, type Foot, type Skill } from "./game"
import { distance, LENGTH, WIDTH, valid, meters, number } from "./tracking"
import { relevantReview, type Tactic } from "./coaching"
import { countLabel } from "./ru"

const issueNames: Record<Skill, string> = {
  serve: "Ошибки на подаче",
  smash: "Удар сверху в сетку",
  touch: "Подставка в сетку",
  return: "Потери на приёме",
  lift: "Подъём в аут",
  drive: "Плоский удар в сетку",
  block: "Блок быстрых ударов",
  short: "Короткий подъём под атаку",
  step: "Первый шаг к волану",
  attack: "Завершение атаки",
  intercept: "Перехват",
  moveBack: "Выход под высокий волан",
  sideRecovery: "Возврат от боковой линии",
  rearRecovery: "Возврат от задней линии",
  netFollow: "Выход к сетке",
  serveBase: "Шаг после подачи",
  receiveStep: "Первый шаг на приёме",
}
const errorNames = {
  serve: "Ошибка на подаче",
  net: "В сетку",
  wide: "Аут за боковую",
  long: "Аут за заднюю",
  miss: "Срыв удара",
  winner: "Атака соперников",
  reply: "Ответ соперников",
  unclear: "Не видно концовку",
}
const shotNames: Record<string, string> = {
  smash: "Смэш",
  overhead: "Удар сверху",
  lift: "Подъём",
  clear: "Высокий удар",
  drop: "Укороченный",
  net: "Подставка",
  drive: "Плоский удар",
  block: "Блок",
  return: "Приём",
  push: "Удар толчком",
  kill: "Добивание",
  serve: "Подача",
}

export function pointLabel(r: Rally, me: number | null, mate: number | null) {
  const detail = relevantReview(r, me)
  if (detail?.reason && r.win === false) {
    const shot = detail.shot && shotNames[detail.shot]
    if (shot && detail.reason === "net") return shot + " в сетку"
    if (shot && (detail.reason === "wide" || detail.reason === "long")) return shot + " в аут"
    return errorNames[detail.reason]
  }
  if (detail?.shot && r.win && detail.player !== undefined && shotNames[detail.shot])
    return shotNames[detail.shot] + " на очко"
  if (r.serve === null) return "Розыгрыш"
  if (me === null) return r.serve ? "Подача первой стороны" : "Подача второй стороны"
  if (!r.serve) return "Прием подачи"
  if (mate === null || r.mine) return "Моя подача"
  return r.mine === false ? "Подача напарника" : "Подача нашей пары"
}

export function incident(r: Rally, me: number | null): Skill | undefined {
  const a = relevantReview(r, me)
  if (!a || r.win !== false || a.player !== me) return
  if (a.cue?.player === me && !a.cue.positive) return a.cue.skill
  if (a.reason === "serve" && r.mine && r.serve) return "serve"
  if (a.reason === "net") {
    if (a.shot === "smash" || a.shot === "drop" || a.shot === "overhead") return "smash"
    if (a.shot === "return") return "return"
    if (a.shot === "net") return "touch"
    if (a.shot === "drive") return "drive"
  }
  if (a.shot === "lift" && (a.reason === "wide" || a.reason === "long")) return "lift"
  if (
    a.shot === "block" &&
    (a.reason === "net" || a.reason === "miss" || a.reason === "long" || a.reason === "wide")
  )
    return "block"
}

// Only a measured position at the reviewed action or a matching last
// contact counts. The last visible position in a rally is not evidence.
export type ErrorFrame = { player: number; time: number; label: string; coached: boolean; shot?: string }
function errorFrame(data: ReportData, r: Rally, player: number, time: number | undefined) {
  if (time == null) {
    const hit = slice(data.events, r.start, r.end).at(-1)
    if (!hit || hit[1] !== player || r.end - hit[0] > 1.6) return
    time = hit[0]
  }
  if (!Number.isFinite(time) || time < r.start || time >= r.end) return
  return time
}

export function analyze(data: ReportData, tips: Tactic[] = []) {
  const { rallies, me } = data
  const known: number[] = [],
    losses: number[] = [],
    mine: number[] = [],
    partner: number[] = [],
    winners: number[] = [],
    unclassified: number[] = []
  const bySkill = new Map<Skill, number[]>(),
    byTip = new Map(tips.map((t) => [t.index, t]))
  const byReason = new Map<string, number[]>()
  const individual = new Map<string, number[]>()
  const errors = new Map<number, ErrorFrame>()
  const causes = new Map<number, keyof typeof errorNames>()
  const addReason = (to: Map<string, number[]>, label: string, i: number) => {
    const rows = to.get(label) ?? []
    rows.push(i)
    to.set(label, rows)
  }
  rallies.forEach((r, i) => {
    // A movement pattern is useful regardless of outcome, but is not
    // evidence of who lost a point or what ended the exchange.
    const tip = byTip.get(i)
    // A reviewed first-step drill can accompany a won or unscored rally.
    // Keep it in practice without attributing a fault or inventing a loss.
    const practice = tip?.reviewed && tip.mode === "step" && tip.skill === "step" && r.win !== false
    const movement = tip?.change !== undefined
    if ((movement || practice) && !tip.positive) {
      const rows = bySkill.get(tip.skill) ?? []
      rows.push(i)
      bySkill.set(tip.skill, rows)
    }
    if (r.win === null) return
    known.push(i)
    if (r.win) return
    losses.push(i)
    const detail = relevantReview(r, me)
    const kind =
      incident(r, me) ?? (movement || tip?.positive || detail?.reason === "unclear" ? undefined : tip?.skill)
    if (kind) {
      const rows = bySkill.get(kind) ?? []
      rows.push(i)
      bySkill.set(kind, rows)
    }
    const auto =
      !detail && tip && !tip.positive && !movement
        ? tip.skill === "serve" && r.mine && r.serve
          ? "serve"
          : tip.skill === "return" && r.serve === false
            ? "net"
            : tip.skill === "block"
              ? "miss"
              : undefined
        : undefined
    const reason = detail?.reason ?? auto
    const player = detail?.player ?? (auto ? me : undefined)
    if (reason === "winner" || reason === "reply") winners.push(i)
    else if (reason && reason !== "unclear" && player != null && (player === me || player === data.mate)) {
      const label = errorNames[reason]
      causes.set(i, reason)
      const t = errorFrame(data, r, player, tip?.time ?? detail?.time ?? detail?.cue?.time)
      if (t !== undefined)
        errors.set(i, {
          player,
          time: t,
          label: tip?.title ?? pointLabel(r, me, data.mate),
          coached: !!tip,
          shot: shotNames[detail?.shot ?? tip?.skill ?? ""] ?? (reason === "serve" ? "Подача" : undefined),
        })
      if (player === me) {
        mine.push(i)
        addReason(individual, label, i)
      } else partner.push(i)
      addReason(byReason, label, i)
    } else unclassified.push(i)
  })
  const problems = [...bySkill.entries()]
    .map(([skill, ids]) => {
      const examples = ids.flatMap((i) => {
        const t = byTip.get(i)
        return t ? [t] : []
      })
      const tally = (key: keyof typeof errorNames) => ids.filter((i) => causes.get(i) === key).length
      const facts = [
        tally("miss") && countLabel(tally("miss"), "срыв удара", "срыва удара", "срывов удара"),
        tally("net") && countLabel(tally("net"), "раз в сетку", "раза в сетку", "раз в сетку"),
        tally("wide") && countLabel(tally("wide"), "аут за боковую", "аута за боковую", "аутов за боковую"),
        tally("long") && countLabel(tally("long"), "аут за заднюю", "аута за заднюю", "аутов за заднюю"),
      ].filter(Boolean)
      let pattern = facts.length > 1 ? facts.join(", ") : ""
      const moves = examples.flatMap((t) => (t.change === undefined ? [] : [t.change]))
      if (moves.length) {
        const lo = number(Math.min(...moves)),
          hi = number(Math.max(...moves))
        const observed = ids.filter((i) => rallies[i].win !== null)
        const lost = observed.filter((i) => rallies[i].win === false)
        const travel = lo === hi ? meters(Math.min(...moves)) : lo + "–" + hi + " м"
        const flank = examples.every((t) => t.flank === examples[0].flank) ? examples[0].flank : undefined
        const line =
          flank === "left" ? "к левой боковой" : flank === "right" ? "к правой боковой" : "к боковой"
        pattern =
          skill === "receiveStep"
            ? `На высокой подаче вы задерживались на месте, затем отходили от сетки на ${travel}.`
            : skill === "serveBase"
              ? `После подачи вы смещались вдоль сетки на ${travel}.`
              : `После удара вы смещались ещё на ${travel} ${skill === "sideRecovery" ? line : "назад"}.`
        if (observed.length >= 2) {
          const sample = countLabel(observed.length, "розыгрыш", "розыгрыша", "розыгрышей")
          const known = observed.length < ids.length ? " с известным исходом" : ""
          pattern +=
            lost.length === observed.length
              ? ` Проиграли все ${sample}${known}.`
              : ` Выиграли ${observed.length - lost.length} из ${observed.length}${known}.`
        }
      }
      // Partner positions can differ between examples. Keep that instruction on its own frame.
      const action =
        skill === "sideRecovery" && examples.length > 1
          ? "Оттолкнитесь внешней ногой к центру, чтобы успеть в другой угол."
          : skill === "serveBase" && examples.length > 1
            ? "Сделайте разножку на ударе соперника. Шагните к волану с ракеткой перед собой."
            : examples[0]?.action
      return { skill, ids, title: issueNames[skill], examples, tip: examples[0], pattern, action }
    })
    .filter((p) => p.tip)
    .sort((a, b) => b.ids.length - a.ids.length || b.examples.length - a.examples.length)
  const strengths = tips.filter(
    (t) => t.positive && (t.change !== undefined || rallies[t.index].win !== false),
  )
  // A known serving side and a known server are different observations.
  // Keep the team denominator even if the server is hidden from the camera.
  const pair = me != null && data.mate != null
  const phase = (label: string, context: string, ids: number[]) => ({
    label, context, ids,
    won: ids.filter((i) => rallies[i].win),
    lost: ids.filter((i) => !rallies[i].win),
  })
  const served = known.filter((i) => rallies[i].serve === true)
  const service = pair ? "На нашей подаче" : "На подаче"
  const phases = [
    phase(service, service, served),
    phase("На приеме", "На приеме", known.filter((i) => rallies[i].serve === false)),
  ].filter((p) => p.ids.length)
  const servers = pair ? [
    phase("Моя подача", "На вашей подаче", served.filter((i) => rallies[i].mine === true)),
    phase("Подача напарника", "На подаче напарника", served.filter((i) => rallies[i].mine === false)),
    phase("Подающий неизвестен", "", served.filter((i) => rallies[i].mine == null)),
  ].filter((p) => p.ids.length) : []
  // Don't select an unidentified player or a tiny sample for a personal replay.
  const samples = [...phases, ...servers].filter((p) => p.context && p.ids.length >= 4)
  const weakest = samples.length > 1
    ? samples.reduce((a, b) => a.lost.length / a.ids.length >= b.lost.length / b.ids.length ? a : b)
    : null

  const ranked = (groups: Map<string, number[]>) =>
    [...groups].map(([label, ids]) => ({ label, ids })).sort((a, b) => b.ids.length - a.ids.length)
  const reasons = ranked(byReason)
  const personal = ranked(individual)
  const breakdown = [
    { label: "Мои ошибки", ids: mine },
    { label: "Ошибки напарника", ids: partner },
    { label: "Соперники пробили", ids: winners },
    { label: "Причина не видна", ids: unclassified },
  ].filter((p) => p.ids.length)
  return {
    known,
    losses,
    mine,
    partner,
    winners,
    unclassified,
    errors,
    problems,
    strengths,
    breakdown,
    reasons,
    personal,
    phases,
    servers,
    weakest,
  }
}
export const compass = [
  "К сетке",
  "Вперёд вправо",
  "Вправо",
  "Назад вправо",
  "Назад",
  "Назад влево",
  "Влево",
  "Вперёд влево",
]
export const sectors = [
  "Слева у сетки",
  "Справа у сетки",
  "Слева в середине",
  "Справа в середине",
  "Слева у задней линии",
  "Справа у задней линии",
]
export function spatial(data: ReportData, id: number, errors?: Map<number, ErrorFrame>) {
  const cells = sectors.map((name, i) => ({
    name,
    group: i,
    v: 0,
    visits: new Map<number, number>(),
    zones: new Map<number, number>(),
  }))
  const directions = compass.map((name) => ({ name, n: 0, visits: new Map<number, number>() }))
  const positions = new Map<number, Foot[]>()
  const faults = cells.map(({ name, group }) => ({
    name,
    group,
    v: 0,
    visits: new Map<number, number>(),
    zones: new Map<number, number>(),
  }))
  const errorPositions = new Map<number, Foot[]>()
  const cellIndex = (p: Foot & { 4: number; 5: number }) => {
    const x = p[5] >= 0.5 ? p[4] : 1 - p[4]
    const depth = Math.min(2, Math.floor(Math.abs(p[5] - 0.5) * 6))
    return 2 * depth + (x >= 0.5 ? 1 : 0)
  }
  let total = 0,
    steps = 0
  data.rallies.forEach((row, index) => {
    const r = inPlay(row)
    const prev = new Map<number, Foot>()
    for (const p of slice(data.players, r.start, r.end)) {
      if (!valid(p) || p[1] !== id || p[6] < 0.35) continue
      // Mirror both axes across the net so left/right follow the player.
      const facing = p[5] >= 0.5 ? 1 : -1
      const cell = cells[cellIndex(p)]
      const path = positions.get(index) ?? []
      path.push(p)
      positions.set(index, path)
      cell.v++
      total++
      if (!cell.visits.has(index)) {
        cell.visits.set(index, p[0])
        cell.zones.set(index, zone(p))
      }
      const a = prev.get(p[1])
      prev.set(p[1], p)
      if (!a || !valid(a)) continue
      const dt = p[0] - a[0],
        d = distance(a, p)
      if (dt <= 0 || dt > 0.21 || d === null || d < 0.18 || d / dt > 8.5 || Math.min(a[6], p[6]) < 0.35)
        continue
      const dx = (p[4] - a[4]) * WIDTH * facing
      const dy = (a[5] - p[5]) * LENGTH * facing
      const dir = directions[(Math.round((Math.atan2(dx, dy) * 4) / Math.PI) + 8) % 8]
      steps++
      dir.n++
      if (!dir.visits.has(index)) dir.visits.set(index, p[0])
    }
  })
  for (const [index, e] of errors ?? []) {
    if (e.player !== id) continue
    const nearest = positions
      .get(index)
      ?.filter((p) => p[6] >= 0.45 && Math.abs(e.time - p[0]) <= 0.11)
      .sort((a, b) => Math.abs(e.time - a[0]) - Math.abs(e.time - b[0]))[0]
    if (!nearest || !valid(nearest)) continue
    const cell = faults[cellIndex(nearest)]
    cell.v++
    cell.visits.set(index, nearest[0])
    cell.zones.set(index, zone(nearest))
    errorPositions.set(index, [nearest])
  }
  return { cells, directions, total, steps, positions, faults, errorPositions }
}

// Count only errors that have an observed location. A player can have
// more errors in the loss table when the camera briefly loses their feet.
export function shotBreakdown(grid: ReturnType<typeof spatial>, errors: Map<number, ErrorFrame>) {
  const groups = new Map<string, number[]>()
  for (const index of grid.errorPositions.keys()) {
    const name = errors.get(index)?.shot ?? "Другие"
    const ids = groups.get(name) ?? []
    ids.push(index)
    groups.set(name, ids)
  }
  return [...groups].map(([label, ids]) => ({ label, ids })).sort((a, b) => b.ids.length - a.ids.length)
}

// The link in a lesson must open exactly the same mistakes. A shot
// can have several outcomes, but the lesson may only be about one of them.
export function lessonCourt(
  grid: ReturnType<typeof spatial> | undefined,
  errors: Map<number, ErrorFrame>,
  ids: number[],
) {
  if (!grid || ids.length < 2) return
  const group = ids.filter((i) => grid.errorPositions.has(i))
  if (!group.length) return
  const index = group.find((i) => errors.get(i)?.coached) ?? group[0]
  const shot = errors.get(index)?.shot
  if (!shot || group.some((i) => errors.get(i)?.shot !== shot)) return
  const all = shotBreakdown(grid, errors).find((g) => g.label === shot)
  if (!all || all.ids.length !== group.length) return
  const area = grid.faults.findIndex((cell) => cell.visits.has(index))
  if (area < 0) return
  return { selection: { role: 0, mode: 3, shot, area, index }, count: group.length }
}

export function onlyShots(grid: ReturnType<typeof spatial>, ids?: number[]) {
  if (!ids) return grid
  const keep = new Set(ids)
  const filter = <T>(entries: Map<number, T>) => new Map([...entries].filter(([i]) => keep.has(i)))
  return {
    ...grid,
    errorPositions: filter(grid.errorPositions),
    faults: grid.faults.map((cell) => {
      const visits = filter(cell.visits)
      return { ...cell, visits, v: visits.size, zones: filter(cell.zones) }
    }),
  }
}
