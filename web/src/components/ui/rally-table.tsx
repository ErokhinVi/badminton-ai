"use client"
import { useState } from "react"
import { Play } from "lucide-react"
import { AnimatedNumber } from "@/components/ui/animated-number"
import { TransitionPanel } from "@/components/ui/transition-panel"
import { Select } from "@/ui/select"
import type { Filter } from "@/ui/stats"
type Group = { label: string; ids: number[] }

export function RallyTable({
  breakdown,
  reasons,
  personal,
  losses,
  open,
}: {
  breakdown: Group[]
  reasons: Group[]
  personal: Group[]
  losses: number[]
  open: Filter
}) {
  const [mode, pick] = useState(0)
  const views = [{ label: "Все потери", title: "Проиграли", rows: breakdown }]
  if (personal.length) views.push({ label: "Мои", title: "Мои ошибки", rows: personal })
  if (
    reasons.length &&
    reasons.reduce((n, r) => n + r.ids.length, 0) > personal.reduce((n, r) => n + r.ids.length, 0)
  )
    views.push({ label: "Пары", title: "Ошибки пары", rows: reasons })
  const active = views[mode] ? mode : 0
  const { title, rows } = views[active]
  const ids = active ? rows.flatMap((p) => p.ids).sort((a, b) => a - b) : losses
  return (
    <section className="abCard lossTable">
      <header className="row spread wrap">
        <h3>Где отдали очки</h3>
        <button
          className="inline"
          aria-label={ids.length + ", " + title.toLocaleLowerCase("ru") + ", показать розыгрыши"}
          onClick={() => open(ids, title)}
        >
          <Play size={14} fill="currentColor" />
          <AnimatedNumber value={ids.length} />
        </button>
      </header>
      {views.length > 1 && <Select labels={views.map((v) => v.label)} value={active} onChange={pick} />}
      <div
        className="lossRows"
        style={{ "--max-rows": Math.max(...views.map((v) => v.rows.length)) } as React.CSSProperties}
      >
        <TransitionPanel activeIndex={active} className="lossBreakdown">
          {rows.map((p, i) => (
            <button
              key={p.label}
              onClick={() => open(p.ids, active ? title + " · " + p.label.toLowerCase() : p.label)}
            >
              <span>{p.label}</span>
              <span className="rateBar">
                <i
                  style={{
                    transform: "scaleX(" + p.ids.length / ids.length + ")",
                    background: "var(--zone-" + i + ")",
                  }}
                />
              </span>
              <b>{p.ids.length}</b>
            </button>
          ))}
        </TransitionPanel>
      </div>
    </section>
  )
}
