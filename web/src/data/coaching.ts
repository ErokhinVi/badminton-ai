import {
  lower,
  slice,
  type Review,
  type Cue,
  type Rally,
  type ReportData,
  type XY,
  type Point,
  type Foot,
} from "./game"
import { distance, LENGTH, valid, type Pair, playbackPath } from "./tracking"

export type Tactic = Cue & { index: number; reviewed: boolean }
export const skills = {
  serve: "Короткая подача",
  smash: "Удар сверху",
  touch: "Игра у сетки",
  return: "Приём подачи",
  lift: "Подъём от сетки",
  drive: "Плоский удар",
  block: "Блок",
  short: "Короткий ответ",
  step: "Первый шаг",
  attack: "Завершение атаки",
  intercept: "Перехват",
  moveBack: "Движение назад",
}

type Frame = NonNullable<ReportData["projections"]>[number]
function frameAt(data: ReportData, t: number) {
  const frames = data.projections
  if (!frames?.length) return
  const i = lower(frames, t)
  const f = [frames[i - 1], frames[i]]
    .filter(Boolean)
    .sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0]
  if (!f || Math.abs(f[0] - t) > 0.085 || !f.every(Number.isFinite)) return
  return f
}
function project(frame: Frame, x: number, y: number): XY | undefined {
  const [, a, b, c, d, e, f, g, h] = frame,
    z = 1 + g * x + h * y
  if (z <= 0.0001) return
  const pt: XY = [(a * x + b * y + c) / z, (d * x + e * y + f) / z]
  return pt.every((v) => v > 0.015 && v < 0.985) ? pt : undefined
}
// Use the floor plane at a terminal drop only. A flying shuttle has no
// unambiguous ground position in a single camera view.
function floor(data: ReportData, p: Point): XY | undefined {
  const frame = frameAt(data, p[0])
  if (!frame) return
  const [, a, b, c, d, e, f, g, h] = frame,
    [, x, y] = p
  const r = a - g * x,
    s = b - h * x,
    u = d - g * y,
    v = e - h * y
  const det = r * v - s * u
  if (Math.abs(det) < 0.00001) return
  const xx = ((x - c) * v - (y - f) * s) / det,
    yy = (r * (y - f) - u * (x - c)) / det
  if (xx <= 0.04 || xx >= 0.96 || yy < 0.01 || yy > 0.99) return
  return [xx, yy]
}

function settled(people: Foot[], id: number, t: number) {
  const points = slice(people, t - 0.33, t + 0.09).filter((p) => p[1] === id && valid(p) && p[6] >= 0.45)
  if (points.length < 3 || points.at(-1)![0] - points[0][0] < 0.19) return
  const p = points.reduce((a, b) => (Math.abs(a[0] - t) < Math.abs(b[0] - t) ? a : b))
  if (!valid(p) || Math.abs(p[0] - t) > 0.09 || points.some((q) => (distance(p, q) ?? 10) > 0.45)) return
  return p
}

function fallingEnd(data: ReportData, shot: Point[]) {
  const last = shot.at(-1)
  if (!last || shot.length < 6) return
  const tail = shot.slice(-5)
  if (
    tail.some((p, i) => i && (p[0] - tail[i - 1][0] > 0.09 || p[2] < tail[i - 1][2] - 0.008)) ||
    last[2] - tail[0][2] < 0.042
  )
    return
  return floor(data, last)
}

// A suggested arc is intentionally separate from the measured flight. Put its
// high point just above the highest point reached in this exchange.
function arcTarget(start: Point, to: XY, top: number): XY {
  return [(start[1] + to[0]) / 2, Math.max(0.028, 2 * top - (start[2] + to[1]) * 0.5)]
}

function service(data: ReportData, r: Rally, shot: Point[], id: number): Cue | undefined {
  const a = shot[0],
    last = shot.at(-1)!
  if (
    !a ||
    r.mine !== true ||
    r.serve !== true ||
    r.win === null ||
    shot.length < 12 ||
    a[0] - r.start > 0.64 ||
    last[0] - a[0] < 0.52 ||
    last[0] - a[0] > 1.35 ||
    r.end - last[0] > 1.55 ||
    shot.some((p, i) => i && p[0] - shot[i - 1][0] > 0.11)
  )
    return
  const hits = slice(data.events, r.start, r.end)
  if (hits.some(([t, h]) => t > a[0] + 0.17 || (h !== null && h !== id))) return
  const pos = settled(data.players, id, a[0])
  if (!pos || Math.abs(pos[2] - a[1]) > 0.16 || pos[3] - a[2] < 0.055 || pos[3] - a[2] > 0.37) return
  const f = frameAt(data, a[0])
  if (!f || Math.abs(pos[5] - 0.5) * LENGTH < 1.88) return
  const to = project(f, pos[4] > 0.5 ? 0.435 : 0.565, pos[5] > 0.5 ? 0.33 : 0.67)
  const landing = fallingEnd(data, shot)
  if (!landing || !to || Math.abs(to[0] - a[1]) < 0.055) return
  const depth = (landing[1] - 0.5) * LENGTH * (pos[5] > 0.5 ? -1 : 1)
  const apex = Math.min(...shot.map((p) => p[2]))
  // Require a diagonal, uninterrupted flight. A receiver's return can also
  // end at the net within a second, even when the hit detector misses it.
  const forward = Math.sign(to[0] - a[1])
  if (
    shot.some(
      (p, i) =>
        i &&
        ((p[1] - shot[i - 1][1]) * forward < -0.012 ||
          (i >= 4 && (p[1] - shot[i - 4][1]) * forward < -0.019)),
    ) ||
    apex < a[2] - 0.2 ||
    apex > a[2] - 0.006 ||
    depth < -0.52 ||
    (r.win ? depth < 2.04 || depth > 2.48 || (pos[4] - 0.5) * (landing[0] - 0.5) >= 0 : depth > 1.86)
  )
    return
  const xy: XY = [a[1], a[2]]
  const servedShort = depth > 0.45
  return {
    player: id,
    skill: "serve",
    time: a[0],
    mode: "shot",
    ...(r.win ? { positive: true } : {}),
    title: r.win ? "Подача за линию" : servedShort ? "Чуть глубже на подаче" : "Поднимите подачу над лентой",
    fact: r.win
      ? "Волан опустился сразу за короткой линией. Вы выиграли очко на подаче."
      : servedShort
        ? "Волан упал перед линией подачи."
        : "Волан опустился у самой сетки.",
    action: r.win
      ? "Сохраните длину движения и точку касания. Повторите эту подачу из соседнего квадрата."
      : servedShort
        ? "Чуть дольше проведите ракетку вперёд. Цельтесь на ладонь за короткую линию по диагонали."
        : "Откройте ракетку чуть сильнее и направьте волан вперёд над лентой в соседний квадрат.",
    drill: "Положите полотенце за линией подачи. Посчитайте попадания из десяти попыток с каждой стороны.",
    shuttle: xy,
    from: xy,
    to: r.win ? [last[1], last[2]] : to,
    via: arcTarget(a, r.win ? [last[1], last[2]] : to, apex - (r.win ? 0 : 0.026)),
  }
}

function returnIntoNet(data: ReportData, r: Rally, shot: Point[], id: number): Cue | undefined {
  if (r.win !== false || r.serve !== false || shot.length < 18) return
  const first = shot[0],
    last = shot.at(-1)!
  const hits = slice(data.events, r.start, r.end)
  const hit = hits.at(-1)
  if (
    !hit ||
    hit[1] !== id ||
    hit[0] - first[0] < 0.46 ||
    hit[0] - first[0] > 1.2 ||
    first[0] - r.start > 0.52 ||
    hits.slice(0, -1).some(([t, h]) => h === id || t > first[0] + 0.15) ||
    last[0] - hit[0] < 0.48 ||
    last[0] - hit[0] > 1.46 ||
    r.end - last[0] > 0.72 ||
    shot.some((p, i) => i && p[0] - shot[i - 1][0] > 0.14)
  )
    return
  const landing = fallingEnd(data, shot)
  if (!landing || Math.abs(landing[1] - 0.5) * LENGTH > 0.58) return
  // A measured reversal can fall between two audio timestamps.
  let k = lower(shot, hit[0] - 0.052)
  for (let j = k + 1; j < shot.length && shot[j][0] <= hit[0] + 0.052; j++) {
    if (shot[j][2] > shot[k][2]) k = j
  }
  const contact = shot[k],
    before = shot[k - 3],
    after = shot[k + 3]
  if (
    !contact ||
    !before ||
    !after ||
    Math.abs(contact[0] - hit[0]) > 0.05 ||
    (contact[1] - before[1]) * (after[1] - contact[1]) >= 0 ||
    contact[2] - before[2] < 0.031 ||
    contact[2] - after[2] < 0.026
  )
    return
  const here = slice(data.players, before[0] - 0.09, before[0] + 0.09).find(
    (p) => p[1] === id && valid(p) && p[6] >= 0.5,
  )
  const f = frameAt(data, before[0])
  if (
    !here ||
    !valid(here) ||
    !f ||
    Math.abs(here[2] - contact[1]) > 0.2 ||
    here[3] - contact[2] < 0.042 ||
    here[3] - contact[2] > 0.41
  )
    return
  const to = project(f, here[4], here[5] > 0.5 ? 0.38 : 0.62)
  if (!to || (to[0] - contact[1]) * (after[1] - contact[1]) <= 0 || Math.abs(to[0] - contact[1]) < 0.055)
    return
  const top = Math.min(...shot.slice(k).map((p) => p[2]))
  const xy: XY = [before[1], before[2]]
  return {
    player: id,
    skill: "return",
    time: before[0],
    mode: "shot",
    title: "Встретьте подачу выше",
    fact: "Волан опускается перед ракеткой. После приёма он упал у сетки.",
    action:
      "Начните движение навстречу чуть раньше. Встретьте волан перед корпусом и проведите его за ленту.",
    drill:
      "Попросите напарника подать десять раз коротко. Принимайте перед собой и считайте, сколько раз волан опустится за сеткой.",
    shuttle: xy,
    from: xy,
    to,
    via: arcTarget(before, to, top - 0.026),
  }
}

function overhead(data: ReportData, r: Rally, shot: Point[], id: number): Cue | undefined {
  const marker = r.estimate?.fault
  if (marker?.shot !== "overhead" || marker.time === undefined || marker.player !== id || r.win !== false)
    return
  const k = lower(shot, marker.time - 0.001)
  const contact = shot[k],
    before = shot[k - 3]
  if (
    !contact ||
    Math.abs(contact[0] - marker.time) > 0.01 ||
    !before ||
    contact[0] - before[0] < 0.058 ||
    contact[0] - before[0] > 0.18
  )
    return
  const frame = frameAt(data, before[0])
  const player = slice(data.players, before[0] - 0.09, before[0] + 0.09).find(
    (p) => p[1] === id && valid(p) && p[6] >= 0.55,
  )
  if (!frame || !player || !valid(player)) return
  const to = project(frame, 0.5, player[5] > 0.5 ? 0.275 : 0.725)
  if (!to || Math.abs(to[0] - contact[1]) < 0.14 || (to[0] - contact[1]) * (player[2] - contact[1]) > 0)
    return
  return {
    player: id,
    time: before[0],
    mode: "shot",
    skill: "smash",
    title: "Выше над лентой из глубины",
    fact: "Вы сыграли сверху из глубины корта. Волан опустился у сетки.",
    action: "Встретьте волан чуть выше. Направьте удар в середину корта с запасом над лентой.",
    drill:
      "Из задней зоны сыграйте пять раз в середину на половине силы. Добавьте скорость, когда вся серия пройдёт над сеткой.",
    shuttle: [before[1], before[2]],
    from: [contact[1], contact[2]],
    to,
    via: [0.5 * (contact[1] + to[0]), Math.max(0.05, before[2] - 0.07)],
  }
}

// A failed block has two distinct observed legs: a fast shuttle coming at the
// player, then a short pop-up falling on their own side. A flight through the
// pair, a service return or a hidden landing is insufficient on its own.
function failedBlock(data: ReportData, r: Rally, shot: Point[], id: number, mate?: number): Cue | undefined {
  if (r.win !== false || shot.length < 21) return
  const last = shot.at(-1)!
  if (r.end - last[0] > 0.82) return
  const landing = fallingEnd(data, shot)
  if (!landing || Math.abs(landing[1] - 0.5) * LENGTH < 1.5) return
  const hits = slice(data.events, r.start, r.end)
  for (let k = shot.length - 9; k >= 6; k--) {
    const p = shot[k],
      before = shot[k - 3],
      after = shot[k + 3]
    const t = p[0],
      dx = p[1] - before[1],
      dt = t - before[0]
    if (last[0] - t > 1.46) break
    if (
      last[0] - t < 0.6 ||
      t - r.start < 1.47 ||
      dt > 0.21 ||
      dt < 0.055 ||
      after[0] - t > 0.21 ||
      Math.abs(dx) < 0.032 ||
      Math.abs(dx) / dt < 0.33 ||
      p[2] - before[2] < 0.021 ||
      p[2] - after[2] < 0.026 ||
      last[2] - p[2] < 0.065 ||
      Math.abs(after[1] - p[1]) > Math.abs(dx) * 0.58 ||
      hits.some(([time, who]) => time > t + 0.18 || (Math.abs(time - t) < 0.1 && who !== null && who !== id))
    )
      continue
    const leg = shot.slice(k - 5)
    if (
      leg.some(
        (q, i) => i && (q[0] - leg[i - 1][0] > 0.15 || (i <= 5 && (q[1] - leg[i - 1][1]) * dx <= 0)),
      ) ||
      shot.slice(k - 2, k + 3).some((q) => q[2] > p[2] + 0.003)
    )
      continue
    const rise = shot.slice(k)
    const high = rise.reduce((a, b) => (a[2] < b[2] ? a : b))
    if (
      p[2] - high[2] < 0.073 ||
      high[0] - t < 0.16 ||
      rise.some(
        (q, i) => i && (q[0] <= high[0] ? q[2] > rise[i - 1][2] + 0.012 : q[2] < rise[i - 1][2] - 0.012),
      )
    )
      continue

    const people = slice(data.players, t - 0.12, t + 0.12).filter((q) => valid(q) && q[6] >= 0.55)
    const near = people.filter((q) => q[1] === id).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0]
    if (
      !near ||
      !valid(near) ||
      Math.abs(near[0] - t) > 0.09 ||
      (near[5] - 0.5) * (landing[1] - 0.5) <= 0 ||
      Math.abs(near[5] - 0.5) * LENGTH < 2.35 ||
      Math.hypot((landing[0] - near[4]) * 6.1, (landing[1] - near[5]) * LENGTH) > 2.05 ||
      near[3] - p[2] < 0.08 ||
      near[3] - p[2] > 0.37
    )
      continue
    const gap = (near[2] - p[1]) * Math.sign(dx)
    if (gap < 0.012 || gap > 0.13) continue
    // Do not attribute a shared or obscured contact to either teammate.
    if (
      mate !== undefined &&
      (!people.some((q) => q[1] === mate) ||
        people.some((q) => q[1] === mate && Math.abs(q[2] - p[1]) < gap + 0.053))
    )
      continue
    const frame = frameAt(data, before[0])
    if (!frame) continue
    const to = project(frame, near[4], near[5] > 0.5 ? 0.395 : 0.605)
    const meet = shot[k - 2]
    if (!to || (meet[1] - to[0]) * Math.sign(dx) < 0.136) continue
    const when = shot[k - 4]
    const top = Math.max(0.08, Math.min(when[2] - 0.085, high[2] - 0.02))
    return {
      player: id,
      skill: "block",
      mode: "shot",
      time: when[0],
      title: "Короткий блок перед собой",
      fact: "После быстрого удара в корпус волан взлетел вверх и упал на вашей стороне.",
      action: "Вынесите ракетку вперёд и мягко направьте волан по прямой за сетку. Хват можно чуть ослабить.",
      drill:
        "Попросите напарника сыграть десять раз в корпус. Считайте, сколько блоков легло между сеткой и линией подачи.",
      shuttle: [when[1], when[2]],
      from: [meet[1], meet[2]],
      to,
      via: [to[0] + (meet[1] - to[0]) * 0.17, Math.max(0.048, 2 * top - (meet[2] + to[1]) * 0.5)],
    }
  }
}

// Do not infer attack or defence from the gap between partners. Only use a
// measured opponent contact with a tracked descent, a loss and an unobstructed
// first step by the closer player. Stop on the first frame after the strike.
function shortReply(data: ReportData, r: Rally, shot: Point[], id: number, mate?: number): Cue | undefined {
  if (r.win !== false || shot.length < 12) return
  const hits = slice(data.events, r.start, r.end)
  const last = shot.at(-1)!,
    hit = hits.at(-1)
  if (
    !hit ||
    hit[1] === null ||
    hit[1] === id ||
    hit[1] === mate ||
    hit[0] - r.start < 0.55 ||
    r.end - last[0] > 0.85
  )
    return
  const path = shot.slice(lower(shot, hit[0] - 0.01)),
    first = path[0]
  if (
    !first ||
    first[0] - hit[0] > 0.08 ||
    last[0] - first[0] < 0.56 ||
    last[0] - first[0] > 1.35 ||
    last[2] - first[2] < 0.16 ||
    path.some((p, i) => i && p[0] - path[i - 1][0] > 0.105)
  )
    return
  const landing = floor(data, last)
  if (!landing || Math.abs(landing[1] - 0.5) * LENGTH > 1.95 || Math.abs(landing[1] - 0.5) < 0.055) return
  const p = settled(data.players, id, first[0]),
    f = frameAt(data, first[0])
  if (!p || !f || (landing[1] - 0.5) * (p[5] - 0.5) <= 0 || Math.abs(p[5] - 0.5) * LENGTH < 3.6) return
  const dx = (landing[0] - p[4]) * 6.1,
    dy = (landing[1] - p[5]) * LENGTH
  const dist = Math.hypot(dx, dy)
  if (dist < 2 || dist > 5.5) return
  const team =
    mate === undefined
      ? []
      : slice(data.players, first[0] - 0.09, first[0] + 0.11).filter((q) => q[1] === mate && valid(q))
  if (
    mate !== undefined &&
    (!team.length ||
      team.some((q) => Math.hypot((q[4]! - landing[0]) * 6.1, (q[5]! - landing[1]) * LENGTH) < dist + 0.65))
  )
    return
  const after = settled(data.players, id, first[0] + 0.34)
  if (!after || (distance(p, after) ?? 10) > 0.37) return
  const to = project(f, p[4] + dx / (6.1 * dist), p[5] + dy / (LENGTH * dist))
  if (!to) return
  return {
    player: id,
    skill: "step",
    title: "Начните выход к сетке",
    time: first[0],
    mode: "step",
    fact: "После удара соперника вы остались в глубине. Волан опустился перед вами у сетки.",
    action: "На ударе соперника сделайте разножку. Перенесите вес вперед и тянитесь ракеткой к волану.",
    drill:
      "Попросите партнера чередовать короткий и высокий ответы. Начинайте движение, как только увидите направление.",
    shuttle: [first[1], first[2]],
    from: [p[2], p[3]],
    to,
  }
}

export function relevantReview(r: Rally, me: number | null) {
  const review: Review | undefined = r.review ?? r.estimate?.fault
  if (!review || review.outcome !== r.win || me === null || !review.side.includes(me)) return
  // Keep the original note so reverting an edit restores the matching advice.
  if (
    review.shot === "serve" &&
    (review.reason === "winner" || review.reason === "reply") &&
    review.outcome === false
  )
    return r.serve === false ? review : undefined
  if (review.shot === "return" && r.serve !== false) return
  if (review.shot === "serve" || review.reason === "serve" || review.cue?.skill === "serve") {
    const server = review.player ?? review.cue?.player
    if (!r.serve || (server !== undefined && (server === me) !== r.mine)) return
  }
  return review
}

export function tactics(data: ReportData, pair: Pair | undefined, count: number): Tactic[] {
  const me = data.me
  const tips: Tactic[] = []
  if (me === null || (!pair && count !== 2)) return tips
  const track = playbackPath(data)
  const mate = pair?.find((i) => i !== me)
  data.rallies.forEach((r, index) => {
    const review = relevantReview(r, me)
    let cue = review?.cue
    if (!r.review && r.win !== null && (!r.estimate?.fault || (review?.player === me && r.win === false))) {
      const path = slice(track, r.start, r.end)
      cue =
        service(data, r, path, me) ??
        returnIntoNet(data, r, path, me) ??
        overhead(data, r, path, me) ??
        failedBlock(data, r, path, me, mate) ??
        shortReply(data, r, path, me, mate)
    }
    if (
      !cue ||
      cue.player !== me ||
      cue.time < r.start ||
      cue.time >= r.end ||
      ![...cue.to, ...cue.from, ...cue.shuttle].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
    )
      return
    tips.push({ ...cue, index, reviewed: !!r.review })
  })
  return tips
}
