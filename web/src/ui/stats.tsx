"use client"
import { api } from "@/data/api"
import { useMemo, useState, useEffect, useRef } from "react"
import { ArrowRight } from "@phosphor-icons/react/ssr"
import { Advice, ReportData, Foot, Rally, pct, slice, zone } from "@/data/game"
import { points } from "@/data/ru"
import { Select } from "./common"
export type ZoneVisits = { times: Map<number, number>; zone: number; description: string }
export type Filter = (ids: number[], label: string, visits?: ZoneVisits) => void
const levels = ["задняя треть", "центр", "у сетки", "у сетки", "центр", "задняя треть"]
const label = (i: number) =>
  (i < 6 ? "Дальняя" : "Ближняя") + " сторона, " + levels[i >> 1] + (i % 2 ? " справа" : " слева")
type Cell = { value: number; times: Map<number, number> }
function grid() {
  return Array.from({ length: 12 }, (): Cell => ({ value: 0, times: new Map() }))
}
export function density(report: ReportData, role: number) {
  const cells = grid()
  const dots: number[][] = []
  report.rallies.forEach((r, i) => {
    for (const p of slice(report.players, r.start, r.end)) {
      if (
        report.me === null
          ? !role || role === p[1] + 1
          : (role !== 1 && p[1] === report.me) || (role !== 0 && p[1] === report.mate)
      ) {
        const z = zone(p)
        if (z < 0) continue
        if (!cells[z].times.has(i)) cells[z].times.set(i, p[0])
        cells[z].value++
        dots.push([p[4]!, p[5]!])
      }
    }
  })
  return { cells, dots }
}
const share = (n: number, total: number) => (n > 0 && n / total < 0.005 ? "<1%" : pct(n, total))
// Bin measured feet, then smooth over a small, fixed distance on the court.
// The percentages still use the original observations, never the gradient.
function Heatmap({ dots }: { dots: number[][] }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = ref.current!,
      ctx = el.getContext("2d")
    if (!ctx) return
    const w = el.width,
      h = el.height
    const counts = new Uint32Array(w * h),
      field = new Float32Array(w * h)
    for (const [x, y] of dots)
      counts[Math.min(w - 1, Math.floor(x * w)) + w * Math.min(h - 1, Math.floor(y * h))]++
    const radius = 8
    const weights = Array.from({ length: radius ** 2 + 1 }, (_, i) => Math.exp(-i / 15))
    counts.forEach((n, key) => {
      if (!n) return
      const x = key % w,
        y = Math.floor(key / w)
      for (let j = Math.max(0, y - radius); j <= Math.min(h - 1, y + radius); j++) {
        for (let i = Math.max(0, x - radius); i <= Math.min(w - 1, x + radius); i++) {
          const d = (i - x) ** 2 + (j - y) ** 2
          if (d <= radius ** 2) field[i + j * w] += n * weights[d]
        }
      }
    })
    const peak = Math.max(1, ...field)
    const image = ctx.createImageData(w, h)
    const ramp = [
      [74, 203, 186],
      [93, 228, 163],
      [223, 244, 99],
      [255, 201, 65],
      [255, 116, 72],
    ]
    field.forEach((v, i) => {
      if (!v) return
      const intensity = Math.sqrt(v / peak)
      const s = intensity * (ramp.length - 1)
      const k = Math.min(ramp.length - 2, Math.floor(s))
      for (let c = 0; c < 3; c++) image.data[i * 4 + c] = ramp[k][c] + (s - k) * (ramp[k + 1][c] - ramp[k][c])
      image.data[i * 4 + 3] = Math.min(241, Math.round(440 * intensity))
    })
    ctx.putImageData(image, 0, 0)
  }, [dots])
  return <canvas aria-hidden="true" ref={ref} width={98} height={216} />
}
function Court({
  cells,
  dots,
  open,
  count,
  subject,
}: {
  cells: Cell[]
  dots?: number[][]
  open: Filter
  count: number
  subject: string
}) {
  const available = new Set(cells.flatMap((c) => Array.from(c.times.keys()))).size
  const total = cells.reduce((s, c) => s + c.value, 0)
  const max = Math.max(...cells.map((c) => c.value), 1)
  if (!total)
    return <p className="quiet">Нет измерений внутри корта. Проверьте разметку и видимость стоп на записи.</p>
  return (
    <div className="mapBlock">
      <div className="map">
        {dots && <Heatmap dots={dots} />}
        <svg viewBox="0 0 244 536" aria-hidden="true">
          <path
            d="M0 0H244V536H0Z M18 0V536M226 0V536 M0 30H244 M0 506H244 M0 189H244 M0 347H244 M122 0V189 M122 347V536"
            fill="none"
            stroke="var(--chalk)"
            strokeWidth={2}
          />
          <path d="M0 268H244" stroke="white" strokeWidth="4" strokeDasharray="6 3" />
        </svg>
        <div>
          {cells.map(({ value, times }, i) => (
            <button
              key={i}
              title={label(i) + " · " + value + " из " + total}
              aria-label={label(i) + " · " + share(value, total) + (!dots ? " " + value : "")}
              disabled={!value}
              onClick={() => open([...times.keys()], subject, { times, zone: i, description: label(i) })}
            >
              <i style={{ opacity: dots ? 0 : Math.sqrt(value / max) * 0.7 }} />
              {value > 0 ? (
                <span>
                  {share(value, total)}
                  {!dots && <small>{value}</small>}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>
      <div className="stack">
        <b>{dots ? "Доля наблюдений в зоне" : "Последняя позиция"}</b>
        {dots && (
          <div className="heatScale">
            <small>Реже</small>
            <i />
            <small>Чаще</small>
          </div>
        )}
        <p>
          {dots
            ? "По кадрам, где видны стопы. Сверху дальняя сторона корта."
            : "Учитываем положение ваших стоп в последние полсекунды розыгрыша."}
        </p>
        <small>
          Розыгрыши с отметками · {available} из {count}
          {dots ? " / Измерений · " + total.toLocaleString("ru-RU") : ""}
        </small>
        <small>Нажмите на зону для повтора.</small>
      </div>
    </div>
  )
}
function Formation({ data, open }: { data: ReportData; open: Filter }) {
  const { front, side } = data.summary
  if (!front && !side) return <p>Партнеры не видны одновременно на одной стороне.</p>
  return (
    <>
      <div className="row wrap legend pairLegend">
        <span>
          <i style={{ background: "var(--accent)" }} />
          Друг за другом · {pct(front, front + side)}
        </span>
        <span>
          <i style={{ background: "var(--unmarked)" }} />
          Рядом · {pct(side, front + side)}
        </span>
      </div>
      <div className="formation" role="group" aria-label="Расстановка по розыгрышам">
        {data.rallies.map((r, i) => {
          const grouped = new Map<number, Foot[]>()
          slice(data.players, r.start, r.end)
            .filter((p) => (p[1] === data.me || p[1] === data.mate) && zone(p) >= 0)
            .forEach((p) => grouped.set(p[0], [...(grouped.get(p[0]) || []), p]))
          const pairs = [...grouped.values()].filter(
            (ps) => ps.length === 2 && (ps[0][5]! - 0.5) * (ps[1][5]! - 0.5) >= 0,
          )
          const n = pairs.filter(
            ([a, b]) => Math.abs(a[5]! - b[5]!) * 13.4 > Math.abs(a[4]! - b[4]!) * 6.1,
          ).length
          return (
            <button
              key={i}
              aria-description={
                pairs.length ? "Друг за другом. Открыть розыгрыш" : "Нет совместных наблюдений"
              }
              title={"Друг за другом · " + pct(n, pairs.length)}
              disabled={!pairs.length}
              onClick={() => open([i], "Расстановка · № " + (i + 1))}
            >
              <b>{pairs.length ? pct(n, pairs.length) : "–"}</b>
              <span>
                {pairs.length > 0 && <i style={{ transform: "scaleY(" + n / pairs.length + ")" }} />}
              </span>
              <small>№ {i + 1}</small>
            </button>
          )
        })}
      </div>
      <small>Нажмите на столбец, чтобы открыть розыгрыш. Учитываем кадры, где видно обоих партнеров.</small>
    </>
  )
}
const outcomes = [
  { name: "Победы", filter: "Только победы", color: "var(--won)" },
  { name: "Поражения", filter: "Только поражения", color: "var(--lost)" },
  { name: "Без исхода", filter: "Только без исхода", color: "var(--unmarked)" },
]
function HitChart({ data, open }: { data: ReportData; open: Filter }) {
  const [picked, set] = useState<number>()
  const rows = data.rallies
  const bins: number[][][] = Array.from({ length: 4 }, () => [[], [], []])
  const counts = [0, 0, 0]
  rows.forEach((r, i) => {
    if (r.hits == null) return
    const k = r.win == null ? 2 : r.win ? 0 : 1
    counts[k]++
    bins[Math.min(3, Math.floor(r.hits / 5))][k].push(i)
  })
  const total = counts.reduce((a, b) => a + b, 0)
  if (!total) return <p>Не удалось распознать удары. Их число можно указать в редакторе розыгрыша.</p>
  const legend = counts.filter(Boolean).length > 1
  const selected = picked !== undefined && legend && counts[picked] ? picked : undefined
  // Fix the scale across filters. Only the row is a hit target, including
  // when a single observed rally contributes less than one pixel.
  const largest = Math.max(...bins.map((groups) => groups.reduce((s, g) => s + g.length, 0)))
  return (
    <>
      <div className="hitChart" role="group" aria-label="Число ударов и количество розыгрышей">
        {["До 4", "5–9", "10–14", "15+"].map((label, i) => {
          const groups = bins[i]
          const ids = selected === undefined ? groups.flat().sort((a, b) => a - b) : groups[selected]
          const phrase = (i === 3 ? "От 15" : label) + " ударов"
          const name = [phrase, selected !== undefined && outcomes[selected].name, points(ids.length)]
            .filter(Boolean)
            .join(" · ")
          const detail = groups
            .map((group, j) => (group.length ? outcomes[j].name + " " + group.length : ""))
            .filter(Boolean)
            .join(", ")
          return (
            <button
              type="button"
              className="barrow"
              key={label}
              disabled={!ids.length}
              aria-description={legend && selected === undefined && detail ? detail : "Открыть розыгрыши"}
              title={selected === undefined && legend ? detail : name}
              onClick={() => open(ids, name)}
            >
              <span>{label}</span>
              <span className="barTrack" aria-hidden="true">
                <span className="bar" style={{ transform: "scaleX(" + ids.length / largest + ")" }}>
                  {groups.map((group, j) =>
                    group.length && (selected === undefined || selected === j) ? (
                      <i
                        key={j}
                        style={{
                          width: (group.length / ids.length) * 100 + "%",
                          background: legend ? outcomes[j].color : "var(--accent)",
                        }}
                      />
                    ) : null,
                  )}
                </span>
              </span>
              <b>{ids.length}</b>
            </button>
          )
        })}
      </div>
      {legend && (
        <div className="hitLegend legend row" role="group" aria-label="Исход розыгрыша">
          {outcomes.map(({ name, filter, color }, j) =>
            counts[j] ? (
              <button
                type="button"
                key={name}
                onClick={() => set(selected === j ? undefined : j)}
                aria-label={filter}
                aria-pressed={selected === j}
              >
                <i style={{ background: color }} />
                {name}
              </button>
            ) : null,
          )}
        </div>
      )}
      <small>
        В среднем за розыгрыш · {data.summary.avg?.toLocaleString("ru-RU")}. Учтено {total} из {rows.length}.
        {rows.some((r) => r.autoHits) &&
          " Если волан пропал из кадра, часть ударов могла не попасть в подсчет."}
      </small>
    </>
  )
}
export function Stats({
  data,
  open,
  role,
  set,
}: {
  data: ReportData
  open: Filter
  role: number
  set: (index: number) => void
}) {
  const people = useMemo(
    () => Array.from(new Set(data.players.map((p) => p[1]))).sort((a, b) => a - b),
    [data.players],
  )
  const selected = data.me === null && role > 0 ? people[role - 1] + 1 : role
  const { cells, dots } = useMemo(() => density(data, selected), [data, selected])
  const { rallies: rows, summary: s } = data
  const ends = grid()
  s.ends.forEach((z, i) => {
    if (z !== null) {
      const r = rows[i]
      const at = slice(data.players, Math.max(r.start, r.end - 0.55), r.end)
        .filter((p) => p[1] === data.me && zone(p) === z)
        .at(-1)?.[0]
      // Older reports may contain stale summaries. Link only measurable frames.
      if (at !== undefined) {
        ends[z].value++
        ends[z].times.set(i, at)
      }
    }
  })
  const ids = (test: (r: Rally) => boolean) => rows.flatMap((r, i) => (test(r) ? [i] : []))
  return (
    <div className="charts cols enter">
      {!!data.players.length && (
        <section className="panel stack">
          <h3>{data.me === null ? "Позиции игроков" : "Где вы играли"}</h3>
          {data.me === null && (
            <Select labels={["Все", ...people.map((i) => "№ " + (i + 1))]} value={role} onChange={set} />
          )}
          {data.mate !== null && <Select labels={["Я", "Партнер", "Вместе"]} value={role} onChange={set} />}
          <Court
            cells={cells}
            dots={dots}
            open={open}
            count={rows.length}
            subject={
              data.me === null
                ? selected
                  ? "Игрок № " + selected
                  : "Все игроки"
                : ["Я", "Партнер", "Пара"][role]
            }
          />
        </section>
      )}
      {data.me !== null && (
        <section className="panel stack">
          <h3>Где вы закончили розыгрыш</h3>
          {data.mate !== null && <small>Только ваши позиции</small>}
          <Court cells={ends} open={open} count={rows.length} subject="Конец розыгрыша" />
        </section>
      )}
      {data.mate !== null && (
        <section className="panel stack">
          <h3>Расстановка пары</h3>
          <Formation data={data} open={open} />
        </section>
      )}
      <section className="panel stack">
        <h3>Удары за розыгрыш</h3>
        <HitChart data={data} open={open} />
      </section>
      {rows.some((r) => r.serve !== null && r.win !== null) && (
        <section className="panel stack">
          <h3>Подача и прием</h3>
          {["На подаче", "На приеме"].map((l, i) => {
            const a = ids((r) => r.serve === !i && r.win !== null),
              b = a.filter((j) => rows[j].win)
            return (
              <button className="row spread" key={i} disabled={!a.length} onClick={() => open(a, l)}>
                {l}
                <b>
                  {a.length ? pct(b.length, a.length) + " · " + b.length + " из " + a.length : "Нет отметок"}
                </b>
              </button>
            )
          })}
          <small>Только розыгрыши с указанными подачей и исходом.</small>
        </section>
      )}
      {s.scores.length > 0 && (
        <section className="panel stack">
          <h3>Разница в счете</h3>
          {s.scores.map(({ game, score }) => {
            const a = ids((r) => r.game === game && r.win !== null)
            let delta = 0
            const values = [0, ...a.map((i) => (delta += rows[i].win ? 1 : -1))]
            const height = Math.max(2, ...values.map(Math.abs))
            return (
              <button className="scoreLine" key={game} onClick={() => open(a, "Гейм " + game)}>
                Гейм {game} · {score.join(" : ")}
                <svg viewBox="0 0 400 80" aria-hidden="true">
                  <path d="M0 40H400" stroke="var(--line)" />
                  <polyline
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={3}
                    points={values
                      .map((v, i) => [(400 * i) / a.length, 40 - (v / height) * 36].join(","))
                      .join(" ")}
                  />
                </svg>
              </button>
            )
          })}
        </section>
      )}
    </div>
  )
}

const cache = new WeakMap<ReportData, Advice>()
export function Coaching({ id, data, open }: { id: string; data: ReportData; open: Filter }) {
  const [result, set] = useState<Advice | undefined>(data.advice || cache.get(data))
  const [error, fail] = useState(""),
    [attempt, retry] = useState(0)
  useEffect(() => {
    if (data.advice || cache.has(data)) return
    let active = true
    api<Advice>("/matches/" + id + "/advice")
      .then((res) => {
        cache.set(data, res)
        if (active) set(res)
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [id, data, attempt])
  if (error)
    return (
      <div role="alert">
        {error}{" "}
        <button
          className="btn"
          onClick={() => {
            fail("")
            retry((a) => a + 1)
          }}
        >
          Повторить
        </button>
      </div>
    )
  if (!result) return <p role="status">Подбираем упражнения по розыгрышам…</p>
  if (!result.items.length)
    return (
      <p className="quiet">
        Для совета пока мало данных. Проверьте границы, подачу и результат каждого розыгрыша.
      </p>
    )
  return (
    <div className="stack enter">
      {result.items.map((f) => (
        <section className="advice" key={f.title}>
          <div>
            <h3>{f.title}</h3>
            <p>{f.fact}</p>
          </div>
          <div>
            <b>Упражнение</b>
            <p>{f.exercise}</p>
          </div>
          <button className="btn" onClick={() => open(f.ids, f.title)}>
            Видео <ArrowRight />
          </button>
        </section>
      ))}
      <small>Упражнения подобраны по видимым отрезкам игры.</small>
    </div>
  )
}
