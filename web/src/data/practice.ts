import { lower, type Cue, type Practice, type Repetition, type WristFrame, type XY } from "./game"
import type { Tactic } from "./coaching"

type WristTip = Omit<Cue, "skill" | "shuttle" | "mode" | "player"> & {
  mode: "wrist"
  label: string
  index: number
}
export type VideoTip = Tactic | WristTip
export const recovery = (r: Repetition) => (r.reset === null ? null : r.reset - r.bottom)
export const seconds = (value: number) => value.toFixed(1).replace(".", ",") + " с"

export function wristAt(practice: Practice, t: number): WristFrame | undefined {
  const { frames } = practice
  const i = lower(frames, t)
  const a = frames[i - 1],
    b = frames[i]
  if (b && b[0] - t < 0.0001) return b
  if (!a || !b || b[0] - a[0] > 0.09) {
    if (a && t - a[0] < 0.025) return a
    if (b && b[0] - t < 0.025) return b
    return
  }
  const q = (t - a[0]) / (b[0] - a[0])
  const mix = (x: number, y: number) => x + (y - x) * q
  const blend = (p: XY, r: XY): XY => [mix(p[0], r[0]), mix(p[1], r[1])]
  const wrist = (p: XY | null, r: XY | null) => (p && r ? blend(p, r) : q < 0.25 ? p : q > 0.75 ? r : null)
  return [t, wrist(a[1], b[1]), wrist(a[2], b[2]), blend(a[3], b[3]), mix(a[4], b[4])]
}

export function wristHeight(frame: WristFrame | undefined, hand: 1 | 2) {
  const pos = frame?.[hand]
  if (!frame || !pos) return "Не видна"
  const height = (pos[1] - frame[3][1]) / (frame[4] - frame[3][1])
  return height < -0.14
    ? "Выше плеч"
    : height < 0.13
      ? "У плеч"
      : height < 0.5
        ? "У груди"
        : height < 1
          ? "У пояса"
          : "Ниже бедра"
}

export function practiceTips(practice: Practice): WristTip[] {
  const { repeats } = practice
  const tips: WristTip[] = []
  const high = repeats.filter((r) => r.freeHigh)
  const candidates = repeats
    .flatMap((r, i) => {
      const elapsed = recovery(r)
      return elapsed != null ? [{ i, r, elapsed }] : []
    })
    .sort((a, b) => a.elapsed - b.elapsed)
  const fast = candidates[0],
    slow = candidates.at(-1)
  const compare = fast && slow && slow.elapsed - fast.elapsed > 0.22
  const focus = high.find((r) => !compare || (r !== slow.r && r !== fast.r)) ?? high[0]
  if (focus) {
    const shot = wristAt(practice, focus.prep)
    if (shot?.[2]) {
      const [x, y] = shot[3]
      const left = practice.arm === "r"
      const side = left ? "левую" : "правую"
      tips.push({
        index: repeats.indexOf(focus),
        mode: "wrist",
        label: left ? "Левая кисть" : "Правая кисть",
        time: focus.prep,
        title: "Подтяните " + side + " руку",
        fact:
          high.length === repeats.length
            ? "В каждом повторе ракетка уже идет вниз, а свободная рука еще наверху."
            : high.length === 1
              ? "Ракетка уже пошла вниз, а свободная рука еще наверху."
              : "В " +
                high.length +
                " из " +
                repeats.length +
                " повторов свободная рука остается наверху, когда ракетка уже идет вниз.",
        action: left
          ? "Когда правый локоть пойдет вперед, подтяните левую руку к груди."
          : "Когда левый локоть пойдет вперед, подтяните правую руку к груди.",
        drill:
          "Повторите замах без волана вполсилы. Поднимите свободную руку. Когда поворачиваете корпус, подтяните локоть к боку.",
        from: shot[2],
        to: [x + (shot[2][0] - x) * 0.44, y + (shot[4] - y) * 0.28],
        via: [shot[2][0], y],
      })
    }
  }
  if (compare) {
    for (const sample of [fast, slow]) {
      const { r, i, elapsed } = sample
      if (tips.some((t) => t.index === i)) continue
      const frame = wristAt(practice, r.bottom)
      const reset = r.reset !== null ? wristAt(practice, r.reset) : undefined
      if (!frame?.[1] || !reset?.[1]) continue
      const [x, y] = frame[3]
      const positive = sample === fast
      const target: XY = positive
        ? reset[1]
        : [x + 0.55 * (reset[1][0] - reset[3][0]), y + 0.28 * (frame[4] - y)]
      tips.push({
        index: i,
        time: r.bottom,
        mode: "wrist",
        label: practice.arm === "r" ? "Правая кисть" : "Левая кисть",
        title: positive ? "Быстрый возврат" : "Ракетку перед собой",
        fact: positive
          ? "В этом повторе кисть поднялась к груди за " + seconds(elapsed) + "."
          : "Здесь кисть вернулась к груди за " +
            seconds(elapsed) +
            ", в повторе №" +
            (fast.i + 1) +
            " за " +
            seconds(fast.elapsed) +
            ".",
        action: positive
          ? "Сразу после проводки верните ракетку перед собой, как в этом повторе."
          : "После проводки сразу поднимите ракетку перед собой, чтобы успеть к следующему удару.",
        drill:
          "Сделайте замах и верните ракетку перед собой. В конце проводки пусть напарник покажет, куда бить дальше.",
        positive,
        from: frame[1],
        to: target,
        via: [target[0], frame[1][1] - 0.05],
      })
    }
  }
  return tips.sort((a, b) => a.time - b.time)
}
