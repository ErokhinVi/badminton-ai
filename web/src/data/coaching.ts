import {
  inPlay,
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
import { distance, LENGTH, WIDTH, meters, valid, type Pair, playbackPath } from "./tracking"

type Movement = Cue & { change: number; flank?: "left" | "right" }
export type Tactic = Cue & {
  index: number
  reviewed: boolean
  earlierReceive?: number
} & Partial<Pick<Movement, "change" | "flank">>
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
  sideRecovery: "Возврат от боковой",
  rearRecovery: "Возврат из глубины",
  netFollow: "Выход к сетке",
  serveBase: "Шаг после подачи",
  receiveStep: "Приём в глубине",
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
    Math.abs(a[0] - inPlay(r).start) > 0.64 ||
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
    Math.abs(first[0] - inPlay(r).start) > 0.52 ||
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

// Movement is observable even if the rally's outcome or final shot is missing.
// Evaluate in court metres, then project just the instruction into the video.
type Planted = Foot & { 4: number; 5: number }
const depth = (p: Planted) => Math.abs(p[5] - 0.5) * LENGTH
const lateral = (p: Planted) => (p[4] - 0.5) * WIDTH

function footAt(players: Foot[], id: number, t: number) {
  return slice(players, t - 0.085, t + 0.085)
    .filter((p): p is Planted => p[1] === id && valid(p) && p[6] >= 0.45)
    .sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0]
}

// A return that is visible even when the serve itself was hidden by the net.
// The receiver must be across the net and the server must actually have
// stepped towards the T before the return, not after seeing its direction.
function serveBase(data: ReportData, r: Rally, id: number, mate?: number): Movement | undefined {
  if (!r.mine || !r.serve || mate === undefined) return
  const { start, end } = inPlay(r)
  const reply = slice(data.events, start, start + 1.1).find(([, who]) => who !== id)
  if (!reply || reply[1] == null || reply[1] === mate || reply[0] - start < 0.45 || reply[0] >= end) return
  const [t, receiver] = reply
  const flight = slice(data.shuttle, t - 0.42, t + 0.04)
  if (flight.length < 8 || flight.some((p, i) => i && p[0] - flight[i - 1][0] > 0.08)) return
  const mark = flight.find((p) => p[0] >= t - 0.38 && p[3] >= 0.5)
  const hit = flight.find((p) => Math.abs(p[0] - t) < 0.035 && p[3] >= 0.45)
  if (!mark || !hit || t - mark[0] < 0.28 || Math.hypot(hit[1] - mark[1], hit[2] - mark[2]) < 0.05) return
  const a = footAt(data.players, id, mark[0]),
    b = footAt(data.players, id, t)
  const other = footAt(data.players, receiver, t)
  if (!a || !b || !other || distance(a, b) === null || (b[5] - 0.5) * (other[5] - 0.5) >= 0) return
  const change = Math.abs(lateral(b) - lateral(a))
  if (
    depth(a) < 1.98 ||
    depth(a) > 2.85 ||
    Math.abs(depth(a) - depth(b)) > 0.34 ||
    depth(other) > 3.8 ||
    Math.abs(lateral(b)) > 0.18 ||
    Math.abs(lateral(a)) < 0.26 ||
    change < 0.28 ||
    change > 0.85 ||
    lateral(a) * lateral(other) >= 0 ||
    Math.abs(other[2] - hit[1]) > 0.2 ||
    other[3] <= hit[2]
  )
    return
  const frame = frameAt(data, mark[0])
  if (!frame) return
  const from = project(frame, a[4], a[5]),
    to = project(frame, b[4], b[5])
  if (!from || !to || Math.hypot(from[0] - to[0], from[1] - to[1]) < 0.015) return
  return {
    player: id,
    mode: "step",
    time: mark[0],
    from,
    to,
    shuttle: [mark[1], mark[2]],
    positive: true,
    skill: "serveBase",
    change,
    title: "Шаг к центру после подачи",
    fact: `До приёма соперника вы сместились на ${meters(change)} и уже стояли у центральной линии.`,
    action:
      "Сохраните этот короткий шаг после подачи. К касанию соперника держите ракетку перед собой, чтобы встретить плоский ответ.",
    drill:
      "Подайте по пять раз с каждой стороны. Попросите напарника чередовать приём вдоль линии и в центр. После подачи выходите к середине до его касания.",
  }
}

// Use the first measured rising flight, not the later overhead contact.
// Check both the receiving diagonal and where the pair actually moved.
function receiveStep(
  data: ReportData,
  row: Rally,
  track: Point[],
  id: number,
  mate?: number,
): Movement | undefined {
  const { start, end } = inPlay(row)
  const server = row.estimate?.server
  if (
    mate === undefined ||
    !row.estimate?.play ||
    server == null ||
    server === id ||
    server === mate ||
    row.serve !== false ||
    row.estimate.serve !== false ||
    row.win === null ||
    row.win !== row.estimate.win
  )
    return
  const shot = slice(track, Math.max(row.start, start - 0.55), Math.min(end, start + 0.75))
  const mark = shot.find((p) => p[3] >= 0.5)
  if (!mark || mark[0] - start > 0.35) return
  const t = mark[0]
  if (end - t < 1.2) return
  const leg = slice(shot, t, t + 0.37)
  if (
    leg.length < 6 ||
    leg.filter((p) => p[3] >= 0.45).length < 5 ||
    leg.at(-1)![0] - t < 0.16 ||
    leg.some(
      (p, i) =>
        i && (p[0] - leg[i - 1][0] > 0.085 || Math.hypot(p[1] - leg[i - 1][1], p[2] - leg[i - 1][2]) > 0.12),
    ) ||
    mark[2] - Math.min(...leg.map((p) => p[2])) < 0.1 ||
    leg.at(-1)![2] > mark[2] - 0.07
  )
    return
  const a = settled(data.players, id, t)
  const other = settled(data.players, server, t)
  const partner = footAt(data.players, mate, t)
  if (
    !a ||
    !other ||
    !partner ||
    (a[5] - 0.5) * (other[5] - 0.5) >= 0 ||
    lateral(a) * lateral(other) > -0.08 ||
    depth(a) < 1.9 ||
    depth(a) > 4.4 ||
    depth(other) < 1.85 ||
    depth(other) > 3.4 ||
    Math.abs(lateral(other)) > 1.3 ||
    Math.abs(lateral(a)) < 0.45 ||
    (distance(a, partner) ?? 0) < 1.3 ||
    depth(partner) + 0.25 < depth(a) ||
    Math.abs(other[2] - mark[1]) > 0.13 ||
    other[3] - mark[2] < 0.045 ||
    other[3] - mark[2] > 0.37
  )
    return
  const steps = continuousSteps(data, id, t, Math.min(end, t + 1.45))
  const b = steps.at(-1)
  if (
    !b ||
    steps.length < 7 ||
    b[0] - t < 1.05 ||
    steps.slice(-3).some((q) => depth(q) - depth(a) < 0.65) ||
    steps.some((p, i) => i && depth(p) < depth(steps[i - 1]) - 0.25)
  )
    return
  const change = depth(b) - depth(a)
  const cover = footAt(data.players, mate, b[0])
  if (
    change < 1 ||
    change > 3.2 ||
    !cover ||
    (distance(b, cover) ?? 0) < 1.25 ||
    slice(data.events, t - 0.18, b[0]).some(([, who]) => who === mate)
  )
    return
  const opening = steps.filter((p) => p[0] - t <= 0.68)
  const first = opening.at(-1)
  if (!first || first[0] - t < 0.49 || opening.length < 4) return
  const early = depth(first) - depth(a)
  const positive = early >= 0.45
  // Do not blame an ordinary retreat for a later loss. A coaching cue is
  // not a contact, and doesn't assign an error to the receiving player.
  if (!positive && (row.win || end - t > 3.5 || opening.some((p) => Math.abs(depth(p) - depth(a)) > 0.25)))
    return
  const frame = frameAt(data, t)
  if (!frame) return
  const from = project(frame, a[4], a[5]),
    to = project(frame, b[4], b[5])
  if (
    !from ||
    !to ||
    Math.hypot(from[0] - a[2], from[1] - a[3]) > 0.04 ||
    Math.hypot(from[0] - to[0], from[1] - to[1]) < 0.025
  )
    return
  return {
    player: id,
    mode: "step",
    time: t,
    from,
    to,
    shuttle: [mark[1], mark[2]],
    skill: "receiveStep",
    change,
    positive,
    title: positive ? "Ранний шаг назад на приёме" : "Разворот на высокой подаче",
    fact: positive
      ? `За первые ${(first[0] - t).toFixed(1).replace(".", ",")} с вы отошли от сетки на ${meters(early)}. Всего на приёме сместились назад на ${meters(change)}.`
      : `Волан уже пошёл вверх. Первые полсекунды вы почти не отходили от сетки, затем отступили на ${meters(change)}.`,
    action: positive
      ? "Сохраните этот первый шаг. На высокой подаче разворачивайтесь боком и выходите за волан, чтобы встретить его перед собой."
      : "Начните разворот здесь. Отведите назад ногу со стороны ракетки и шагните под волан, чтобы встретить его перед плечом.",
    drill:
      "Попросите напарника чередовать короткие и высокие подачи в один квадрат. На короткую выходите вперёд, на высокую сразу разворачивайтесь боком. После пяти подач смените квадрат.",
  }
}

// A suggested step must still make sense at the reply. Never turn a
// successful recovery or a teammate's interception into a personal error.
function followThrough(data: ReportData, r: Rally, cue: Movement, mate?: number): Movement | undefined {
  const { player: id, time: t } = cue
  const next = slice(data.events, t + 0.24, Math.min(t + 1.65, r.end)).find(([, who]) => who !== null)
  const reply = next && next[1] !== id && next[1] !== mate && next[1] !== null ? next : undefined
  const stop = Math.min(r.end, reply?.[0] ?? t + 1.25)
  const path = continuousSteps(data, id, t, stop)
  const last = path.at(-1)
  if (!last || last[0] - t < 0.68 || stop - last[0] > 0.2) return cue
  const partner = mate === undefined ? undefined : footAt(data.players, mate, last[0])
  if (partner && (distance(partner, last) ?? 0) < 1.1) return
  const rival = reply && reply[1] !== null && footAt(data.players, reply[1], reply[0])
  const atReply = rival && (last[5] - 0.5) * (rival[5] - 0.5) < 0
  const moment = atReply ? "К ответу соперника" : `Через ${(last[0] - t).toFixed(1).replace(".", ",")} с`
  if (cue.skill === "netFollow") {
    if (!partner || depth(partner) - depth(last) < 1 || depth(last) > 3) return
    return {
      ...cue,
      fact: `Вы вышли на ${meters(cue.change)} вперёд. ${moment} вы были в ${meters(depth(last))} от сетки, напарник в ${meters(depth(partner))}.`,
    }
  }
  const rear = cue.skill === "rearRecovery"
  const axis = rear ? depth : (p: Planted) => Math.abs(lateral(p))
  const edge = Math.max(...path.map(axis))
  const returned = edge - axis(last)
  if (returned >= 0.75 || (next && next[1] === mate && next[0] - t < 1.4)) return
  if (
    partner &&
    !rear &&
    Math.sign(lateral(partner)) === Math.sign(lateral(last)) &&
    Math.abs(depth(partner) - depth(last)) < 1.3
  )
    return
  const line = rear ? "задней" : "боковой"
  const gap = (rear ? LENGTH : WIDTH) / 2 - axis(last)
  if (gap < 0) return
  return {
    ...cue,
    fact: `После удара вы сместились ещё на ${meters(cue.change)} ${rear ? "назад" : "к боковой"}. ${moment} до ${line} линии оставалось ${meters(gap)}.`,
  }
}

function continuousSteps(data: ReportData, id: number, a: number, b: number, minScore = 0.45) {
  const steps = slice(data.players, a - 0.07, b).filter(
    (p): p is Planted => p[1] === id && valid(p) && p[6] >= minScore,
  )
  if (
    !steps.length ||
    steps[0][0] - a > 0.16 ||
    steps.some((p, i) => {
      if (!i) return false
      const dt = p[0] - steps[i - 1][0]
      return dt <= 0 || dt > 0.29 || (distance(steps[i - 1], p) ?? Infinity) > 7 * dt
    })
  )
    return []
  return steps
}

// This cue describes a measured change of direction, without assigning a hit.
// Anchor the arrow on a real flight at the turn and project the actual next
// position back into that frame, including on oblique and rotated courts.
function recovery(
  data: ReportData,
  r: Rally,
  shot: Point[],
  id: number,
  mate?: number,
): Movement | undefined {
  if (mate === undefined || r.end - r.start < 1.55) return
  let best: Movement | undefined
  for (const p of slice(data.players, r.start + 0.46, r.end - 0.73)) {
    if (p[1] !== id || !valid(p) || p[6] < 0.55) continue
    const deep = depth(p) > 4.95
    const wide = Math.abs(lateral(p)) > 1.82
    const front = depth(p) < 2.45
    if (!deep && !wide && !front) continue
    const t = p[0]
    const leg = slice(shot, t - 0.18, t + 0.21)
    const mark = leg.filter((s) => s[3] >= 0.52).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0]
    if (
      !mark ||
      Math.abs(mark[0] - t) > 0.07 ||
      leg.length < 5 ||
      !leg.some((s) => Math.hypot(s[1] - mark[1], s[2] - mark[2]) > 0.033)
    )
      continue
    const frame = frameAt(data, mark[0])
    if (!frame) continue
    const steps = continuousSteps(data, id, t - 0.46, t + 0.82)
    const a = steps[0],
      b = steps.at(-1)
    if (!a || !b || b[0] - t < 0.62 || t - a[0] < 0.35) continue
    const partner = footAt(data.players, mate, t),
      later = footAt(data.players, mate, b[0])
    if (
      !partner ||
      !later ||
      (distance(p, partner) ?? 0) < 1.6 ||
      (distance(b, later) ?? 0) < 1.5 ||
      (distance(partner, later) ?? Infinity) > 2.25
    )
      continue
    const back = deep && depth(p) - depth(a) > 0.42 && depth(p) - depth(b) > 0.78
    const net = front && depth(a) - depth(p) > 0.48 && depth(b) - depth(p) > 0.7
    if (!back && !net && !wide) continue
    const axis = back
      ? depth
      : net
        ? (q: Planted) => -depth(q)
        : (q: Planted) => Math.sign(lateral(p)) * lateral(q)
    const change = axis(p) - axis(b)
    if (
      axis(p) - axis(a) < 0.42 ||
      change < 0.73 ||
      change > 2.8 ||
      steps.some((q) => axis(q) > axis(p) + 0.13) ||
      (best && best.change >= change)
    )
      continue
    const cover =
      depth(partner) > depth(p) + 1 && depth(later) > depth(b) + 0.7
        ? "сзади"
        : depth(partner) < depth(p) - 1 && depth(later) < depth(b) - 0.7
          ? "впереди"
          : lateral(partner) * lateral(p) < 0 && lateral(later) * lateral(b) < 0
            ? "на противоположном фланге"
            : undefined
    if (!cover || (net && cover !== "сзади")) continue
    const from = project(frame, p[4], p[5]),
      to = project(frame, b[4], b[5])
    if (
      !from ||
      !to ||
      Math.hypot(from[0] - p[2], from[1] - p[3]) > 0.04 ||
      Math.hypot(from[0] - to[0], from[1] - to[1]) < 0.02
    )
      continue
    const direction = back ? "вперёд" : net ? "от сетки" : "к середине"
    const where = back
      ? "у задней линии"
      : net
        ? "у сетки"
        : lateral(p) * (p[5] - 0.5) < 0
          ? "у левой боковой"
          : "у правой боковой"
    best = {
      skill: back ? "rearRecovery" : net ? "moveBack" : "sideRecovery",
      mode: "step",
      positive: true,
      time: mark[0],
      player: id,
      from,
      to,
      change,
      shuttle: [mark[1], mark[2]],
      title: back ? "Выход из глубины" : net ? "Возврат после выпада" : "Возврат от боковой",
      fact: `Вы сменили направление ${where} и за ${(b[0] - t).toFixed(1).replace(".", ",")} с сместились на ${meters(change)} ${direction}. Напарник остался ${cover}.`,
      action: back
        ? "Повторяйте первый шаг вперёд сразу после торможения. Остановитесь на разножке к удару соперника."
        : net
          ? "После выпада оттолкнитесь передней ногой и вернитесь к линии подачи. Оставьте заднюю зону напарнику."
          : "Оттолкнитесь внешней ногой в корт, как здесь. Сохраните расстояние до напарника на следующем шаге.",
      drill: net
        ? "Чередуйте выпады к сетке справа и слева. После каждого возвращайтесь к линии подачи за один шаг."
        : back
          ? "Попросите напарника чередовать длинный и короткий удар. После выхода из глубины остановитесь до его касания."
          : "Пусть напарник чередует переводы к боковой и в центр. После каждого выхода возвращайтесь приставным шагом.",
    }
  }
  return best
}

// A rotation or a wide cover is visible even if the hitting arm is hidden.
// Compare the two players on both ends of the step, in court coordinates.
function pairMove(
  data: ReportData,
  r: Rally,
  shot: Point[],
  id: number,
  mate?: number,
): Movement | undefined {
  if (mate === undefined || r.end - r.start < 1.6) return
  for (const a of slice(data.players, r.start, r.end - 0.95)) {
    if (a[1] !== id || !valid(a) || a[6] < 0.45) continue
    const t = a[0]
    const path = continuousSteps(data, id, t, Math.min(t + 1.12, r.end), 0.4)
    const b = path.at(-1)
    if (
      !b ||
      b[6] < 0.45 ||
      b[0] - t < 0.91 ||
      path.length < 6 ||
      path.filter((p) => p[6] >= 0.45).length < 5
    )
      continue
    const last = footAt(data.players, mate, b[0])
    if (!last || (distance(b, last) ?? 0) < 1.65) continue
    const partner = footAt(data.players, mate, t)
    const gain = depth(a) - depth(b)
    const rotation =
      partner &&
      depth(a) > 4 &&
      gain > 1.15 &&
      depth(a) - depth(partner) > 0.45 &&
      depth(last) - depth(b) > 1.35 &&
      depth(last) - depth(partner) > 1.25 &&
      Math.abs(lateral(b)) < 0.9 &&
      continuousSteps(data, mate, t, b[0] + 0.01).length >= 6
    const advance =
      partner &&
      depth(a) > 5.45 &&
      gain > 1.15 &&
      depth(a) - depth(partner) > 1.6 &&
      depth(b) - depth(last) > 1.15 &&
      depth(last) < 3.15 &&
      path.every((p, i) => !i || depth(p) < depth(path[i - 1]) + 0.15)
    const across = Math.abs(lateral(b) - lateral(a))
    // On a short loss after serving, describe only the measured chase.
    // The final contact and the player responsible may both be obscured.
    const wideReply = r.win === false && r.serve && r.mine && r.end - r.start <= 4 && t - r.start <= 1.1
    const cover =
      across > 1.55 &&
      Math.abs(lateral(a)) < 0.58 &&
      Math.abs(lateral(b)) > 1.5 &&
      depth(last) - depth(b) > 1.45 &&
      path.every((p) => depth(p) < 2.9) &&
      Math.abs(depth(a) - depth(b)) < 0.62 &&
      (r.win === true || wideReply)
    const lead = t - r.start > 0.6 ? continuousSteps(data, id, t - 0.6, t + 0.01)[0] : undefined
    const takeBack =
      partner &&
      lead &&
      distance(lead, a) !== null &&
      depth(a) < 3.5 &&
      depth(partner) - depth(a) > 1 &&
      depth(partner) - depth(last) > 1.65 &&
      depth(last) < 2.75 &&
      depth(b) - depth(last) > 1.3 &&
      depth(a) > depth(lead) &&
      gain < -0.25 &&
      lateral(a) * lateral(partner) < 0 &&
      lateral(b) * lateral(last) < 0 &&
      continuousSteps(data, mate, t, b[0] + 0.01).length >= 6
    if (!rotation && !advance && !cover && !takeBack) continue
    const leg = slice(shot, t - 0.13, t + 0.42)
    const mark = leg.find((s) => Math.abs(s[0] - t) < 0.08 && s[3] >= 0.55)
    if (
      !mark ||
      leg.length < 5 ||
      leg.some((s, i) => i > 0 && s[0] - leg[i - 1][0] > 0.09) ||
      !leg.some((s) => Math.hypot(s[1] - mark[1], s[2] - mark[2]) > 0.035)
    )
      continue
    const frame = frameAt(data, mark[0])
    if (!frame) continue
    const from = project(frame, a[4], a[5]),
      to = project(frame, b[4], b[5])
    if (
      !from ||
      !to ||
      Math.hypot(from[0] - a[2], from[1] - a[3]) > 0.04 ||
      Math.hypot(from[0] - to[0], from[1] - to[1]) < 0.025
    )
      continue
    if (takeBack && partner && lead) {
      return {
        player: id,
        mode: "step",
        time: mark[0],
        from,
        to,
        shuttle: [mark[1], mark[2]],
        positive: true,
        change: depth(b) - depth(lead),
        skill: "moveBack",
        title: "Страховка за напарником",
        fact: `Напарник прошёл ${meters(depth(partner) - depth(last))} к сетке. За время смены позиций вы отступили на ${meters(depth(b) - depth(lead))} и остались за ним на другом фланге.`,
        action:
          "Когда напарник выходит к сетке по своей линии, освободите ему место. Как здесь, сделайте шаг назад и приготовьтесь к переводу за его спину.",
        drill:
          "Попросите соперника чередовать короткий ответ под напарника и высокий за него. Меняйтесь ролями после пяти повторов.",
      }
    }
    const where = lateral(b) * (b[5] - 0.5) < 0 ? "влево" : "вправо"
    if (cover && wideReply) {
      const left = where === "влево"
      return {
        player: id,
        mode: "step",
        time: mark[0],
        from,
        to,
        shuttle: [mark[1], mark[2]],
        change: across,
        flank: left ? "left" : "right",
        skill: "serveBase",
        title: "Первый шаг после подачи",
        fact: `За ${(b[0] - t).toFixed(1).replace(".", ",")} с вы сместились на ${meters(across)} ${where} вдоль сетки. Напарник остался на ${meters(depth(last) - depth(b))} глубже.`,
        action: `Сделайте разножку к удару принимающего. На ответ ${where} оттолкнитесь ${left ? "правой" : "левой"} ногой и вынесите ракетку вперёд до выпада.`,
        drill:
          "Подайте коротко. Пусть напарник по очереди отвечает вдоль линии и по диагонали. Встречайте волан перед собой и возвращайтесь к середине.",
      }
    }
    return {
      player: id,
      mode: "step",
      time: mark[0],
      from,
      to,
      shuttle: [mark[1], mark[2]],
      positive: true,
      change: cover ? across : gain,
      skill: advance ? "rearRecovery" : "netFollow",
      title: rotation ? "Смена позиций в паре" : advance ? "Шаг вперёд из глубины" : "Смещение вдоль сетки",
      fact: rotation
        ? `Напарник ушёл в глубину на ${meters(depth(last) - depth(partner))}. Вы продвинулись на ${meters(gain)} и закрыли середину перед ним.`
        : advance
          ? `Вы вышли вперёд на ${meters(gain)}. Напарник остался у сетки, между вами по глубине ${meters(depth(b) - depth(last))}.`
          : `Вы сместились на ${meters(across)} ${where} вдоль сетки. К концу рывка напарник был на ${meters(depth(last) - depth(b))} глубже.`,
      action: rotation
        ? "Когда напарник уходит за высоким воланом, смещайтесь к середине, как здесь. Остановитесь к удару соперника, чтобы перехватить короткий ответ."
        : advance
          ? "Сделайте первый шаг вперёд сразу из задней зоны. Пока напарник впереди, оставьте себе место для повторного удара в глубину."
          : "Если напарник остаётся сзади, двигайтесь вдоль сетки приставными шагами. На последнем шаге разверните ракетку перед собой.",
      drill: rotation
        ? "Попросите соперника чередовать высокие подачи в углы. Один игрок выходит под волан, второй прикрывает середину перед ним."
        : advance
          ? "Чередуйте два длинных удара и один короткий. После каждого длинного возвращайтесь на шаг в корт."
          : "Попросите напарника сыграть пять воланов вдоль сетки в разные стороны. После каждого выпада возвращайтесь к середине.",
    }
  }
}

function footwork(data: ReportData, r: Rally, id: number, mate?: number) {
  let best: Movement | undefined
  const hits = slice(data.events, r.start, r.end)
  for (const [t, hitter] of hits) {
    if (hitter !== id || t - r.start < 0.15 || r.end - t < 0.76) continue
    if (hits.some(([other]) => other !== t && other > t - 0.15 && other < t + 0.56)) continue
    const contact = footAt(data.players, id, t)
    if (!contact || contact[6] < 0.55) continue
    const partner = mate === undefined ? undefined : footAt(data.players, mate, t)
    if (mate !== undefined && (!partner || (distance(contact, partner) ?? 0) < 1.15)) continue
    const steps = slice(data.players, contact[0], Math.min(r.end, contact[0] + 0.62)).filter(
      (p): p is Planted => p[1] === id && valid(p) && p[6] >= 0.4,
    )
    const last = steps.at(-1)
    if (!last || steps.length < 4 || last[0] - contact[0] < 0.44) continue
    if (
      steps.some((p, i) => {
        if (!i) return false
        const dt = p[0] - steps[i - 1][0]
        return dt <= 0 || dt > 0.21 || (distance(p, steps[i - 1]) ?? Infinity) > dt * 7
      })
    )
      continue

    // Require a visible shuttle at the attributed contact, not a predicted
    // extension or a stray point from a neighbouring court.
    const observations = slice(data.shuttle, Math.max(r.start, t - 0.16), t + 0.19)
    const k = observations.findIndex((p) => Math.abs(p[0] - t) < 0.021 && p[3] >= 0.4)
    if (k < 0) continue
    const hit = observations[k]
    let lo = k,
      hi = k
    while (lo > 0 && observations[lo][0] - observations[lo - 1][0] <= 0.085) lo--
    while (hi + 1 < observations.length && observations[hi + 1][0] - observations[hi][0] <= 0.085) hi++
    const ball = observations.slice(lo, hi + 1)
    if (ball.length < 4) continue
    if (Math.abs(hit[1] - contact[2]) > 0.24 || contact[3] - hit[2] < 0.015 || contact[3] - hit[2] > 0.55)
      continue
    if (!ball.some((p) => Math.hypot(p[1] - hit[1], p[2] - hit[2]) > 0.035)) continue
    // Freeze on the first step if the shuttle is still visible, otherwise
    // on contact. Do not put a marker on an unobserved part of its flight.
    const mark = ball.find((p) => p[0] >= t + 0.1 && p[3] >= 0.4) ?? hit
    const frame = frameAt(data, mark[0])
    const start = footAt(data.players, id, mark[0])
    if (!frame || !start || distance(contact, start) === null) continue
    const from = project(frame, start[4], start[5])
    if (!from || Math.hypot(from[0] - start[2], from[1] - start[3]) > 0.04) continue
    const x = lateral(contact),
      edge = Math.abs(lateral(last))
    const out = edge - Math.abs(x),
      back = depth(last) - depth(contact)
    const side = Math.sign(contact[5] - 0.5)
    const outward = Math.sign(x)
    const corner = steps.reduce((a, b) => (depth(a) > depth(b) ? a : b))
    const retreat = depth(corner) - depth(contact)
    const before = footAt(data.players, id, t - 0.4)
    const left = x * side < 0
    const covering = partner && depth(contact) - depth(partner) > 1
    const drift = (axis: (p: Planted) => number) =>
      steps.every((p, i) => !i || axis(p) >= axis(steps[i - 1]) - 0.16)
    const base = {
      player: id,
      mode: "step" as const,
      time: mark[0],
      from,
      shuttle: [mark[1], mark[2]] as XY,
    }
    const make = (
      dx: number,
      dy: number,
      change: number,
      copy: Pick<Cue, "title" | "skill" | "fact" | "action" | "drill" | "positive">,
    ): Movement | undefined => {
      const u = start[4] + dx / WIDTH,
        v = start[5] + (dy * side) / LENGTH
      if (u <= 0 || u >= 1 || v <= 0 || v >= 1 || (v - 0.5) * side <= 0.04) return
      if (partner && Math.hypot((u - partner[4]) * WIDTH, (v - partner[5]) * LENGTH) < 1.2) return
      const to = project(frame, u, v)
      if (!to || Math.hypot(from[0] - to[0], from[1] - to[1]) < 0.018) return
      return { ...base, ...copy, to, change }
    }
    let cue: Movement | undefined
    if (edge >= 2.05 && out >= 0.7 && Math.abs(x) > 0.55 && drift((p) => outward * lateral(p))) {
      cue = make(-outward * 0.85, 0, out, {
        skill: "sideRecovery",
        title: covering
          ? left
            ? "Возврат из левого угла"
            : "Возврат из правого угла"
          : left
            ? "Торможение у левой боковой"
            : "Торможение у правой боковой",
        fact: `После удара вас отнесло ещё на ${meters(out)} к боковой линии. До неё осталось ${meters(WIDTH / 2 - edge)}.`,
        action: covering
          ? "Напарник впереди. Оттолкнитесь внешней ногой в сторону середины задней зоны, чтобы успеть на перевод в другой угол."
          : "Погасите движение на внешней ноге. Сделайте короткий приставной шаг внутрь своей половины и приготовьтесь к ответу.",
        drill:
          "Пусть напарник чередует удары к боковой линии и в середину. После каждого удара оттолкнитесь внешней ногой и успейте остановиться до следующего касания.",
      })
      if (cue) cue.flank = left ? "left" : "right"
    } else if (
      before &&
      distance(before, contact) !== null &&
      depth(contact) - depth(before) > 0.35 &&
      depth(corner) >= 5.55 &&
      retreat >= 0.55 &&
      back >= 0.36 &&
      steps.filter((p) => depth(p) > depth(contact) + 0.4).length >= 2
    ) {
      cue = make(0, -0.85, retreat, {
        skill: "rearRecovery",
        title: "Первый шаг от задней линии",
        fact: `После удара вы отступили ещё на ${meters(retreat)}. До задней линии осталось ${meters(LENGTH / 2 - depth(corner))}.`,
        action:
          "Выйдите под волан раньше. Перенесите вес вперёд при ударе, чтобы первый шаг после него шёл в корт.",
        drill:
          "Сыграйте пять высоких воланов с задней линии. После каждого удара коснитесь ногой отметки на шаг ближе к сетке и снова приготовьтесь к удару.",
      })
    } else if (
      partner &&
      depth(partner) > 4 &&
      depth(contact) >= 2.4 &&
      depth(contact) <= 3.45 &&
      depth(last) <= 2.65 &&
      back < -0.5 &&
      Math.abs(lateral(last)) < 1.55 &&
      drift((p) => -depth(p))
    ) {
      cue = make(lateral(last) - lateral(start), depth(last) - depth(start), -back, {
        skill: "netFollow",
        title: "Выход за своим ударом",
        positive: true,
        fact: `Напарник остался в глубине, а вы сразу продвинулись на ${meters(-back)} к сетке.`,
        action:
          "Повторяйте этот выход, когда напарник страхует сзади. На шаге вперёд держите ракетку перед собой для перехвата.",
        drill:
          "Сыграйте в паре пять серий. После первого удара выйдите на полшага к сетке и перехватите короткий ответ.",
      })
    }
    if (cue) cue = followThrough(data, r, cue, mate)
    if (
      cue &&
      (!best ||
        (best.positive && !cue.positive) ||
        (!!best.positive === !!cue.positive && cue.change > best.change))
    )
      best = cue
  }
  return best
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
    if (!r.review && r.win === null && r.estimate?.withheld) return
    const live = inPlay(r)
    const review = relevantReview(r, me)
    let cue = review?.cue
    if (!r.review && r.win !== null && (!r.estimate?.fault || (review?.player === me && r.win === false))) {
      // A longer replay must not turn a handback into the last shot or
      // suppress a measured landing. Use the same tolerance as hitCount.
      const window =
        live === r
          ? r
          : {
              ...live,
              start: Math.max(r.start, live.start - 2 / 30),
              end: Math.min(r.end, live.end + 2 / 30),
            }
      const path = slice(track, window.start, window.end)
      cue =
        service(data, window, path, me) ??
        returnIntoNet(data, window, path, me) ??
        overhead(data, window, path, me) ??
        failedBlock(data, window, path, me, mate) ??
        shortReply(data, window, path, me, mate)
    }
    if (!cue && !r.review && !r.estimate?.fault)
      cue =
        footwork(data, live, me, mate) ??
        serveBase(data, r, me, mate) ??
        pairMove(data, live, slice(track, live.start, live.end), me, mate) ??
        recovery(data, live, slice(track, live.start, live.end), me, mate) ??
        receiveStep(data, r, track, me, mate)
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
  // Compare only two actual receives by this player in this recording.
  // Choose the closest starting depth, and never describe a movement as
  // the cause of the point.
  const early = tips.filter((t) => t.skill === "receiveStep" && t.positive && data.rallies[t.index].win)
  for (const tip of tips) {
    if (tip.skill !== "receiveStep" || tip.positive) continue
    const a = footAt(data.players, me, tip.time)
    if (!a) continue
    let best: Tactic | undefined,
      gap = 0.5
    for (const example of early) {
      const b = footAt(data.players, me, example.time)
      if (!b) continue
      const diff = Math.abs(depth(b) - depth(a))
      if (diff < gap) {
        best = example
        gap = diff
      }
    }
    if (best) tip.earlierReceive = best.index
  }
  return tips
}
