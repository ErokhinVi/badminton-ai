"use client"
import * as Progress from "@radix-ui/react-progress"
import { Check, FilmStrip, Scan, VideoCamera } from "@phosphor-icons/react/ssr"
import { Game } from "@/data/game"

export function Meter({
  label,
  value,
  compact = false,
}: {
  label: string
  value: number
  compact?: boolean
}) {
  const n = Math.min(100, Math.max(0, Math.floor(value * 100)))
  return (
    <div className={"meter" + (compact ? " compact" : "")}>
      <div className="row spread">
        <span role="status" key={label}>
          {label}
        </span>
        <b>{n}%</b>
      </div>
      <Progress.Root className="track" aria-label={label} value={n}>
        <Progress.Indicator style={{ transform: "scaleX(" + value + ")" }} />
      </Progress.Root>
    </div>
  )
}

export function Job({ m, compact = false }: { m: Game; compact?: boolean }) {
  if (m.status === "error") return <p role="alert">{m.error || "Не удалось разобрать запись"}</p>
  const stage = m.status === "preparing" ? 0 : m.config?.players ? 2 : 1
  return (
    <div className="job stack">
      <Meter label={m.stage} value={m.progress} compact={compact} />
      {!compact && (
        <>
          <ol className="stages">
            {[VideoCamera, Scan, FilmStrip].map((Icon, i) => (
              <li
                key={i}
                aria-current={stage === i ? "step" : undefined}
                className={i < stage ? "complete" : ""}
              >
                {i < stage ? <Check weight="bold" /> : <Icon />}
                {["Видео", m.config && !m.config.players.length ? "Поиск корта" : "Корт", "Розыгрыши"][i]}
              </li>
            ))}
          </ol>
          <p>Вкладку можно закрыть. Разбор останется в «Матчах».</p>
        </>
      )}
    </div>
  )
}

// A neutral illustration while the decoder has no frame to show.
export function CourtPreview() {
  return (
    <svg viewBox="-12 -12 560 268" aria-hidden="true" className="courtPreview">
      <path
        d="M0 0H536V244H0Z M0 18H536M0 226H536 M30 0V244 M506 0V244 M189 0V244 M347 0V244 M0 122H189 M347 122H536"
        strokeWidth="4"
        strokeDasharray="1 9"
        strokeLinecap="round"
        stroke="currentColor"
        fill="none"
      />
      <path d="M268 0V244" stroke="var(--accent)" strokeWidth="5" strokeDasharray="8 6" />
    </svg>
  )
}
