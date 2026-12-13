"use client"
import { useMemo, useRef, useState } from "react"
import { Lightbulb, Timer } from "lucide-react"
import { AnimatedBackground } from "@/components/ui/animated-background"
import { emptyRally, matchInfo, matchTitle, stamp, type Game, type Practice } from "@/data/game"
import { practiceTips, recovery, seconds } from "@/data/practice"
import { repetitions } from "@/data/ru"
import { Player } from "./player"

export function PracticeReport({ m, practice }: { m: Game; practice: Practice }) {
  const { repeats } = practice
  const tips = useMemo(() => practiceTips(practice), [practice])
  const [index, select] = useState(tips[0]?.index ?? 0)
  const r = repeats[index]
  const row = useMemo(() => emptyRally(r.start, r.end), [r])
  const screen = useRef<HTMLDivElement>(null)
  const tip = tips.find((t) => t.index === index)
  const move = (i: number) => {
    if (i < 0 || i >= repeats.length) return
    select(i)
    if (screen.current && screen.current.getBoundingClientRect().top < -88) {
      screen.current.scrollIntoView({
        block: "start",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      })
    }
  }
  return (
    <div className="report stack practiceReport">
      <div className="scoreboard">
        <div className="overview">
          <div>
            <h1>{matchTitle(m)}</h1>
            <p>
              {matchInfo(m)}
              <span>{repetitions(repeats.length)}</span>
            </p>
          </div>
        </div>
      </div>
      <div className="replay" ref={screen}>
        <Player
          m={m}
          r={row}
          index={index}
          pos={index}
          count={repeats.length}
          go={(step) => move(index + step)}
          tips={tips}
          tip={tip}
          example={false}
        />
        <aside className="playlist practiceList" aria-label="Выбор повтора">
          <h3>
            <Timer size={20} /> Возврат в стойку
          </h3>
          <small>Время подъёма кисти от нижней точки до груди</small>
          <div className="practiceItems">
            <AnimatedBackground value={String(index)} className="repeatBg">
              {repeats.map((rep, i) => {
                const note = tips.find((t) => t.index === i)
                const elapsed = recovery(rep)
                return (
                  <button key={i} data-id={String(i)} aria-pressed={i === index} onClick={() => move(i)}>
                    <span>
                      <b>Повтор {i + 1}</b>
                      <time>
                        {stamp(rep.peak)},{Math.floor(rep.peak * 10) % 10}
                      </time>
                    </span>
                    <strong>{elapsed === null ? "—" : seconds(elapsed)}</strong>
                    {note && (
                      <small>
                        <Lightbulb size={15} />
                        {note.title}
                      </small>
                    )}
                    {elapsed === null && !note && <small>Возврат не виден</small>}
                  </button>
                )
              })}
            </AnimatedBackground>
          </div>
        </aside>
      </div>
    </div>
  )
}
