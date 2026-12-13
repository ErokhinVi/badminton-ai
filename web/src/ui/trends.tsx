"use client"
import { AnimatedNumber } from "@/components/ui/animated-number"
import { TransitionPanel } from "@/components/ui/transition-panel"
import Link from "next/link"
import { useState } from "react"
import { ChartLine, Play, Target, Clapperboard, Trophy } from "lucide-react"
import { dateLabel, matchURL, pct, today, type Game } from "@/data/game"
import { personalErrors, phases, winCount } from "@/data/progress"
import { points } from "@/data/ru"
import { useApp } from "./shell"
import { Select } from "./common"

function LossHistory({ games }: { games: Game[] }) {
  const [picked, set] = useState("")
  const reasons = personalErrors(games)
  if (!reasons.length) return null
  const chosen = reasons.find((item) => item.reason === picked) ?? reasons[0]
  const count = reasons.reduce((n, item) => n + item.total, 0)
  return (
    <section className="progressErrors abCard">
      <div>
        <header className="row spread wrap">
          <h3>
            <Target size={19} />
            Мои ошибки
          </h3>
          <small>{points(count)}</small>
        </header>
        <div className="lossBreakdown">
          {reasons.map((item, i) => (
            <button
              key={item.reason}
              onClick={() => set(item.reason)}
              aria-pressed={chosen === item}
              aria-controls="replay-list"
            >
              <span>{item.label}</span>
              <span className="rateBar">
                <i
                  style={{
                    transform: "scaleX(" + item.total / count + ")",
                    background: "var(--zone-" + i + ")",
                  }}
                />
              </span>
              <b>
                <AnimatedNumber value={item.total} />
              </b>
            </button>
          ))}
        </div>
      </div>
      <div id="replay-list">
        <header className="row spread wrap">
          <h3>
            <Clapperboard size={19} />
            Повторы
          </h3>
          <small aria-live="polite">{chosen.label}</small>
        </header>
        <TransitionPanel activeIndex={reasons.indexOf(chosen)} className="matchSamples">
          {chosen.matches.map(({ game, n }) => (
            <Link key={game.id} href={matchURL(game.id) + "#loss-" + chosen.reason} prefetch={false}>
              <span>
                <b>{game.title}</b>
                <small>{dateLabel(game.date, true)}</small>
              </span>
              <span className="samplePlay">
                <Play size={13} fill="currentColor" />
                {points(n)}
              </span>
            </Link>
          ))}
        </TransitionPanel>
      </div>
    </section>
  )
}

function History({ games }: { games: Game[] }) {
  const [picked, set] = useState(0)
  const options = phases.filter(({ id }) => games.some((g) => g.summary?.[id]?.[1]))
  if (!options.length) return null
  const active = options[picked] ? picked : 0
  const { id } = options[active]
  return (
    <section className="abCard progressMatches">
      <header className="row spread wrap">
        <h3>
          <Trophy size={19} />
          Выигранные очки
        </h3>
        <Select labels={options.map((phase) => phase.label)} value={active} onChange={set} />
      </header>
      <TransitionPanel activeIndex={active} className="matchResults">
        {games
          .slice()
          .reverse()
          .map((g) => {
            const value = g.summary?.[id]
            if (!value?.[1]) return null
            return (
              <Link key={g.id} href={matchURL(g.id) + "#phase-" + id} prefetch={false}>
                <span>
                  <b>{g.title}</b>
                  <small>{dateLabel(g.date, true)}</small>
                </span>
                <span className="rateBar">
                  <i style={{ transform: "scaleX(" + value[0] / value[1] + ")" }} />
                </span>
                <small>
                  {value[0]} из {value[1]}
                </small>
                <b>{pct(...value)}</b>
              </Link>
            )
          })}
      </TransitionPanel>
    </section>
  )
}

export function Progress() {
  const { matches } = useApp()
  const [period, set] = useState(1)
  const matchesOnly = matches.filter(
    (g) => !g.repeated && g.status === "ready" && g.summary && !g.summary.repetitions,
  )
  const all = matchesOnly.filter((g) => g.config?.me != null)
  const awaiting = matchesOnly.find((g) => g.config?.me == null && !!g.config?.players.length)
  const since = period === 2 ? "" : today([29, 89][period])
  const games = all
    .filter((g) => g.date >= since)
    .reverse()
    .sort((a, b) => a.date.localeCompare(b.date))
  const total = (key: "won" | "labelled") => games.reduce((s, g) => s + g.summary![key], 0)
  const labels = total("labelled")
  const latest = games.at(-1)
  const blocks = phases.map(({ id, label }) => ({ label, val: winCount(games, id) })).filter((b) => b.val[1])
  return (
    <>
      <div className="row spread wrap libraryHead">
        <h1>Прогресс</h1>
        <Select labels={["Месяц", "Три месяца", "Всё время"]} value={period} onChange={set} />
      </div>
      {!latest ? (
        <section className="stack noHistory panel enter">
          <ChartLine size={38} />
          <h2>
            {all.length
              ? "В этом периоде нет матчей"
              : awaiting
                ? "Выберите себя в матче"
                : "Пока нет разобранных матчей"}
          </h2>
          {all.length ? (
            <button className="inline txt" onClick={() => set(2)}>
              Показать все время
            </button>
          ) : awaiting ? (
            <Link className="inline txt" href={matchURL(awaiting.id)}>
              {awaiting.title}
            </Link>
          ) : (
            <Link href="/app/" className="inline txt">
              Мои матчи
            </Link>
          )}
        </section>
      ) : (
        <>
          {labels > 0 ? (
            <section className="periodTotals" aria-label="За период">
              <div>
                <small>Выиграно очков</small>
                <strong>
                  <AnimatedNumber value={total("won")} /> из {labels}
                </strong>
              </div>
              {blocks.map((b) => (
                <div key={b.label}>
                  <small>{b.label}</small>
                  <strong>{pct(...b.val)}</strong>
                  <small>
                    {b.val[0]} из {b.val[1]}
                  </small>
                </div>
              ))}
            </section>
          ) : (
            <p>Пока нет розыгрышей с определенным счетом.</p>
          )}
          <LossHistory games={games} />
          <History games={games} />
        </>
      )}
    </>
  )
}
