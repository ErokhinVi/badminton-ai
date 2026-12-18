"use client"

// Adapted from Roman Vasnev's Analytics Bento, supplied with the project.
// https://21st.dev/@romanvasnev/components/analytics-bento
import * as React from "react"
import { motion, useReducedMotion } from "motion/react"
import { Play, Dumbbell, CircleCheck, MapPinned } from "lucide-react"
import { pct, stamp, type Game } from "@/data/game"
import { number, type Pair } from "@/data/tracking"
import { type analyze, spatial, lessonCourt } from "@/data/insights"
import type { CourtControls, Filter } from "@/ui/stats"
import { bindShortWords, points } from "@/data/ru"
import { CourtMap } from "./court-map"
import { RallyTable } from "./rally-table"

const ease = (t: number) => 1 - Math.pow(1 - t, 3)
function CountUp({
  value,
  digits = 1,
  duration = 620,
}: {
  value: number
  digits?: number
  duration?: number
}) {
  const ref = React.useRef(null as HTMLSpanElement | null)
  const from = React.useRef(0)
  const reduce = useReducedMotion()
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    if (reduce || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.textContent = number(value, digits)
      from.current = value
      return
    }
    const a = from.current,
      t0 = performance.now()
    let raf = 0
    const f = (now: number) => {
      const t = Math.min(1, (now - t0) / duration),
        v = a + (value - a) * ease(t)
      el.textContent = number(v, digits)
      from.current = v
      if (t < 1) raf = requestAnimationFrame(f)
    }
    raf = requestAnimationFrame(f)
    return () => cancelAnimationFrame(raf)
  }, [value, digits, duration, reduce])
  return <span ref={ref}>{number(value, digits)}</span>
}

type Findings = ReturnType<typeof analyze>
type AnalyticsBentoProps = CourtControls & {
  goToCourt: CourtControls["setCourt"]
  m: Game
  summary: Findings
  pair?: Pair
  open: Filter
  example: boolean
}

function LessonMap({
  grid,
  errors,
  ids,
  title,
  go,
}: {
  grid?: ReturnType<typeof spatial>
  errors: Findings["errors"]
  ids: number[]
  title: string
  go: AnalyticsBentoProps["goToCourt"]
}) {
  const link = lessonCourt(grid, errors, ids)
  if (!link) return null
  const text = link.count === ids.length ? "На карте" : "На карте " + link.count + " из " + ids.length
  return (
    <button
      className="samplePlay mapLesson"
      aria-label={title + ". " + text}
      onClick={() => go(link.selection)}
    >
      <MapPinned size={15} />
      {text}
    </button>
  )
}
function Lessons({
  summary,
  open,
  ownGrid,
  goToCourt,
}: Pick<AnalyticsBentoProps, "summary" | "open" | "goToCourt"> & { ownGrid?: ReturnType<typeof spatial> }) {
  const { problems, strengths } = summary
  const alt = strengths[0]
  if (!problems.length && !alt) return null
  return (
    <section className="abCard lessons">
      <h3>{problems.length ? "Что отработать" : "Что получилось"}</h3>
      {problems.slice(0, 3).map(({ ids, title, tip, skill, examples, pattern, action }, i) => (
        <article key={skill} className="lesson">
          <div>
            <div className="lessonHeading">
              <h4>{title}</h4>
              <button className="lossCount" onClick={() => open(ids, title, tip.index)}>
                {points(ids.length)}
              </button>
            </div>
            {pattern && <span className="lossPattern">{bindShortWords(pattern)}</span>}
            <p>{bindShortWords(action)}</p>
          </div>
          <div className="lessonLinks">
            {examples.map((t) => (
              <button
                key={t.index}
                className="samplePlay"
                onClick={() =>
                  open(
                    examples.map((v) => v.index),
                    title,
                    t.index,
                  )
                }
                aria-label={stamp(t.time) + " — разобрать розыгрыш " + (t.index + 1) + ". " + t.title}
              >
                <Play fill="currentColor" size={13} /> {stamp(t.time)}
              </button>
            ))}
            <LessonMap grid={ownGrid} errors={summary.errors} ids={ids} title={title} go={goToCourt} />
          </div>
          {i === 0 && (
            <div className="drill">
              <Dumbbell size={18} />
              <span>{bindShortWords(tip.drill)}</span>
            </div>
          )}
        </article>
      ))}
      {alt && (
        <button
          className="strength"
          onClick={() =>
            open(
              strengths.map((t) => t.index),
              "Что получилось",
              alt.index,
            )
          }
        >
          <CircleCheck size={19} />
          <span>
            <b>{alt.title}</b>
            <small>{bindShortWords(alt.fact)}</small>
          </span>
          <Play size={16} fill="currentColor" />
        </button>
      )}
    </section>
  )
}

function Starts({ summary, open }: { summary: Findings; open: Filter }) {
  const reduced = useReducedMotion()
  if (!summary.phases.length) return null
  const eligible = summary.phases.filter((p) => p.ids.length >= 4)
  const weakest =
    eligible.length > 1
      ? eligible.reduce((a, b) => (a.lost.length / a.ids.length >= b.lost.length / b.ids.length ? a : b))
      : null
  return (
    <section className="abCard starts">
      <h3>Подача и приём</h3>
      <div className="phaseKey">Выигранные очки</div>
      {summary.phases.map((p) => {
        const n = p.won.length,
          len = p.ids.length
        return (
          <button className="phase" key={p.label} onClick={() => open(p.ids, p.label, p.lost[0])}>
            <span>{p.label}</span>
            <small>
              {n} из {len}
            </small>
            <b>
              <CountUp digits={0} value={Math.round((100 * n) / len)} />%
            </b>
            <span className="rateBar">
              <motion.i
                initial={{ scaleX: reduced ? n / len : 0 }}
                animate={{ scaleX: n / len }}
                transition={{ duration: reduced ? 0 : 0.45, ease: "easeOut" }}
              />
            </span>
          </button>
        )
      })}
      {weakest && weakest.lost.length > 0 && weakest.lost.length / weakest.ids.length >= 0.5 && (
        <button className="losingPhase" onClick={() => open(weakest.lost, weakest.label)}>
          <span>
            {weakest.label}. Проиграли {weakest.lost.length} из {weakest.ids.length}
          </span>
          <Play size={15} fill="currentColor" />
        </button>
      )}
    </section>
  )
}

export function AnalyticsBento({
  m,
  summary,
  pair,
  open,
  court,
  setCourt,
  goToCourt,
  example,
}: AnalyticsBentoProps) {
  const { problems, strengths, breakdown, losses, reasons, personal, errors } = summary
  const data = m.report!
  const ownGrid = React.useMemo(
    () => (data.me == null ? undefined : spatial(data, data.me, errors)),
    [data, errors],
  )
  const lessons = !!(problems.length || strengths.length)
  const attribution = !!(losses.length && summary.unclassified.length !== losses.length)
  const outcomes = attribution || summary.phases.length > 0
  return (
    <div className="ab-root">
      {(lessons || outcomes) && (
        <div className={"skillGrid" + (lessons && outcomes ? " split" : "")}>
          <Lessons open={open} summary={summary} ownGrid={ownGrid} goToCourt={goToCourt} />
          {outcomes && (
            <div className={"analysisSide" + (!lessons ? " alone" : "")}>
              {attribution && (
                <RallyTable
                  breakdown={breakdown}
                  reasons={reasons}
                  personal={personal}
                  losses={losses}
                  open={open}
                />
              )}
              <Starts summary={summary} open={open} />
            </div>
          )}
        </div>
      )}
      <CourtMap
        m={m}
        errors={summary.errors}
        ownGrid={ownGrid}
        totals={[summary.mine.length, summary.partner.length]}
        pair={pair}
        court={court}
        setCourt={setCourt}
        example={example}
        open={open}
      />
      {m.report!.rallies.length === 0 && <p>Нет игровых эпизодов для разбора.</p>}
      {!outcomes && !lessons && m.report!.rallies.length > 0 && (
        <p>На этой записи не удалось уверенно определить, как закончились розыгрыши.</p>
      )}
    </div>
  )
}
