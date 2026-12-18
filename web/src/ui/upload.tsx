"use client"
import { useEffect, useRef, useState } from "react"
import { ChevronLeft, Minus, Plus } from "lucide-react"
import { Game, XY, today } from "@/data/game"
import { api } from "@/data/api"
import { t } from "@/data/ru"
import { Modal } from "./common"
import { Select } from "./select"
import { useApp } from "./shell"

import { adjustCourt, mapPoint, validCourt, visibleKnots, unit } from "@/data/geometry"
import { Meter } from "./progress"
import { CourtLines, fit } from "./court"
const guide: XY[] = [
  [0.3, 0.28],
  [0.7, 0.28],
  [0.94, 0.92],
  [0.06, 0.92],
]
const seeds: XY[] = [
  [0.43, 0.41],
  [0.58, 0.42],
  [0.34, 0.73],
  [0.66, 0.72],
]
const bound = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const cornersText = ["Дальний левый", "Дальний правый", "Ближний правый", "Ближний левый"]
export function Calibration({ game, done }: { game: Game; done: (id: string) => void }) {
  const { profile } = useApp()
  const original = game.config?.corners?.length === 4 ? game.config : null
  const [title, name] = useState(game.title),
    [date, setDate] = useState(game.date)
  const [at, time] = useState(original?.at ?? Math.min(game.duration * 0.25, 120)),
    [frame, seek] = useState(at)
  useEffect(() => {
    const timer = setTimeout(() => time(frame), 180)
    return () => clearTimeout(timer)
  }, [frame])
  const [corners, polygon] = useState<XY[]>(original?.corners || guide),
    [players, place] = useState<XY[]>(original?.players || seeds)
  const [me, choose] = useState<number | null>(original?.me ?? null),
    [mate, pair] = useState<number | null>(original?.mate ?? null)
  const [opponents, aliases] = useState<string[]>(original?.opponents || ["", ""])
  const [step, go] = useState(0),
    [error, fail] = useState(""),
    [hint, note] = useState(""),
    [busy, wait] = useState(false),
    [scale, zoom] = useState(1),
    [picked, select] = useState(0)
  const [size, measure] = useState(16 / 9)
  const [loaded, showFrame] = useState<number | null>(null)
  const ready = loaded === at && at === frame
  const board = useRef<HTMLDivElement>(null)
  const drag = useRef<{ i: number; x: number; y: number; moved: boolean } | null>(null)
  const solo = players.length === 2,
    base = "/matches/" + game.id
  const [anchors, setAnchors] = useState<XY[]>([])
  const inside = !step && anchors.length === 4 && anchors !== unit
  const markers = step ? players : inside ? anchors.map((p) => mapPoint(corners, p)) : corners
  function selectGeometry(shape: XY[], outer = false) {
    const pts = outer ? [] : visibleKnots(shape)
    setAnchors(pts)
    zoom(!outer && pts.length ? 1 : fit(shape))
    select(0)
  }
  function mark(i: number, pos: XY) {
    const next = markers.slice()
    next[i] = pos.map((n) => bound(n, step === 0 ? -7 : 0, step === 0 ? 8 : 1)) as XY
    if (inside) {
      const shape = adjustCourt(anchors, next)
      if (validCourt(shape)) {
        polygon(shape)
        fail("")
      } else fail("Точка слишком далеко. Сдвиньте ее ближе или переключитесь на углы.")
    } else if (!step) polygon(next)
    else place(next)
  }
  function reset() {
    choose(null)
    pair(null)
  }
  function role(i: number) {
    if (me === null || solo || mate !== null) {
      choose(i)
      pair(null)
    } else if (i !== me) pair(i)
    else reset()
  }
  function advance(n: number) {
    go(n)
    fail("")
    select(0)
    if (n === 0) selectGeometry(corners)
    else zoom(1)
  }
  useEffect(() => {
    if (original && at === original.at) {
      polygon(original.corners)
      selectGeometry(original.corners)
      place(original.players)
      choose(original.me)
      pair(original.mate)
      wait(false)
      return
    }
    let alive = true
    wait(true)
    note("")
    fail("")
    reset()
    const timer = setTimeout(() => {
      api<{ corners: XY[]; players: XY[] }>("/matches/" + game.id + "/detect?at=" + at)
        .then((data) => {
          if (!alive) return
          const pts =
            data.players.length === 2 || data.players.length === 4
              ? data.players
              : profile.solo
                ? [seeds[0], seeds[2]]
                : seeds
          const shape = data.corners.length === 4 ? data.corners : guide
          place(pts)
          polygon(shape)
          selectGeometry(shape)
          note(
            data.players.length === pts.length
              ? "Проверьте границы и позиции игроков."
              : "Не все игроки видны. Поправьте точки вручную.",
          )
        })
        .catch(() => {
          if (alive) {
            note("Разметьте корт и игроков вручную.")
            selectGeometry(guide)
            polygon(guide)
            place(seeds)
          }
        })
        .finally(() => {
          if (alive) wait(false)
        })
    }, 240)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [at, game.id, original?.at, profile.solo])
  const valid = () => validCourt(corners)
  async function run() {
    if (!title.trim() || !date || date > today()) {
      fail("Проверьте дату и название.")
      return
    }
    wait(true)
    fail("")
    try {
      await api(base + "/analyze", "POST", {
        revision: game.report?.revision,
        title: title.trim(),
        date,
        at,
        corners,
        players,
        me,
        mate,
        opponents: opponents.slice(0, solo ? 1 : 2),
      })
      done(game.id)
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <>
      <h2 id="modal-heading">
        {step > 0 && (
          <button aria-label="Назад" className="icon" onClick={() => advance(step - 1)}>
            <ChevronLeft size="1em" />
          </button>
        )}
        {["Границы корта", "Игроки", "Начать разбор"][step]}
      </h2>
      {step < 2 ? (
        <>
          <p>
            {step === 0
              ? inside
                ? "Углы за кадром. Совместите четыре точки с пересечениями линий."
                : "Переместите точки в углы корта. 1 и 2 на дальней задней линии."
              : "Перенесите маркеры к стопам игроков. Затем нажмите на свой номер" +
                (solo ? "." : " и номер партнера.")}
          </p>
          <div className="row spread">
            {!step ? (
              <>
                <label className="row">
                  Кадр{" "}
                  <input
                    className="seconds"
                    type="number"
                    step={0.1}
                    min={0}
                    max={game.duration}
                    value={frame}
                    onChange={(e) => {
                      const x = bound(+e.target.value, 0, Math.max(0, game.duration - 0.04))
                      seek(x)
                    }}
                  />
                  с
                </label>
                <div className="row">
                  <button
                    className="icon"
                    aria-label="Уменьшить кадр"
                    title="Уменьшить кадр"
                    onClick={() => zoom((x) => Math.max(1 / 20, x * 0.75))}
                  >
                    <Minus size="1em" />
                  </button>
                  <button
                    className="icon"
                    aria-label="Увеличить кадр"
                    title="Увеличить кадр"
                    onClick={() => zoom((x) => Math.min(1, x / 0.75))}
                  >
                    <Plus size="1em" />
                  </button>
                </div>
              </>
            ) : (
              <Select
                labels={t.formats}
                value={+solo}
                onChange={(i) => {
                  if (!!i !== solo) {
                    reset()
                    select(0)
                    place(i ? [players[0], players[2]] : [players[0], seeds[1], players[1], seeds[3]])
                  }
                }}
              />
            )}
          </div>
          {!step && (
            <input
              type="range"
              min={0}
              max={Math.max(0.01, game.duration - 0.04)}
              step=".1"
              value={frame}
              aria-label="Выбрать кадр"
              onChange={(e) => {
                seek(+e.target.value)
              }}
            />
          )}
          <div
            className="canvas"
            style={{ aspectRatio: size, maxWidth: "min(100%," + size * 48 + "dvh)" }}
            onClick={(e) => {
              if (busy || !ready || e.target !== e.currentTarget) return
              const b = board.current!.getBoundingClientRect()
              mark(picked, [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height])
              select((picked + 1) % markers.length)
            }}
          >
            <div
              className="frame"
              ref={board}
              style={{ width: scale * 100 + "%", height: scale * 100 + "%" }}
            >
              <img
                key={at}
                src={"/api" + base + "/frame?at=" + at}
                onError={() => fail("Кадр недоступен. Выберите другое время.")}
                alt="Стоп-кадр матча"
                draggable={false}
                onLoad={(e) => {
                  measure(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)
                  showFrame(at)
                }}
              />
              {ready && (
                <>
                  <CourtLines corners={corners} grid={!step && valid()} />
                  {markers.map(([x, y], i) => (
                    <button
                      className="marker"
                      aria-label={
                        step ? "Игрок " + (i + 1) : inside ? "Пересечение " + (i + 1) : cornersText[i]
                      }
                      aria-pressed={step ? me === i || mate === i : picked === i}
                      key={i}
                      style={{ left: x * 100 + "%", top: y * 100 + "%" }}
                      disabled={busy || !ready}
                      onPointerDown={(e) => {
                        select(i)
                        e.currentTarget.setPointerCapture(e.pointerId)
                        drag.current = { i, x: e.clientX, y: e.clientY, moved: false }
                      }}
                      onPointerMove={(e) => {
                        const d = drag.current
                        if (
                          !d ||
                          !e.currentTarget.hasPointerCapture(e.pointerId) ||
                          d.i !== i ||
                          Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4
                        )
                          return
                        d.moved = true
                        const b = board.current!.getBoundingClientRect()
                        mark(i, [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height])
                      }}
                      onKeyDown={(e) => {
                        const d = ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].indexOf(e.key)
                        if (d >= 0) {
                          e.preventDefault()
                          mark(i, [x + [-1, 0, 1, 0][d] * 0.005, y + [0, -1, 0, 1][d] * 0.005])
                        }
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (step && (!drag.current?.moved || !e.detail)) role(i)
                        else select(i)
                        drag.current = null
                      }}
                    >
                      <b>{step && me === i ? "Я" : step && mate === i ? "П" : i + 1}</b>
                    </button>
                  ))}
                </>
              )}
            </div>
            {!ready && !error && (
              <span className="frameLoading" role="status">
                Открываем кадр…
              </span>
            )}
          </div>
          {busy || !ready ? (
            ready ? (
              <p role="status">Ищем игроков на кадре…</p>
            ) : null
          ) : !step ? (
            <>
              <div className="row spread wrap">
                <small>{hint}</small>
                {inside ? (
                  <button className="inline txt" onClick={() => selectGeometry(corners, true)}>
                    По углам
                  </button>
                ) : (
                  !corners.every(([x, y]) => x >= 0 && y >= 0 && x <= 1 && y <= 1) &&
                  visibleKnots(corners).length === 4 && (
                    <button className="inline txt" onClick={() => selectGeometry(corners)}>
                      По линиям
                    </button>
                  )
                )}
              </div>
              <Select
                labels={cornersText.map((s, i) => (inside ? "Точка " + (i + 1) : i + 1 + " " + s))}
                value={picked}
                onChange={select}
              />
            </>
          ) : (
            <>
              <div className="row spread">
                <b>
                  {me === null
                    ? "Нажмите на себя"
                    : !solo && mate === null
                      ? "Нажмите на партнера"
                      : "Игроки выбраны"}
                </b>
                <button onClick={reset}>Сбросить</button>
              </div>
              <div className="options">
                {players.map((_, i) => (
                  <button
                    className="pill"
                    aria-pressed={i === me || i === mate}
                    key={i}
                    onClick={() => role(i)}
                  >
                    № {i + 1}
                    {i === me ? " (я)" : i === mate ? " (партнер)" : ""}
                  </button>
                ))}
              </div>
            </>
          )}
          <button
            className="btn gold"
            disabled={busy || !ready || (!!step && (me === null || (!solo && mate === null)))}
            onClick={() => {
              if (!valid()) {
                fail("Проверьте порядок углов. Линии не должны пересекаться.")
                return
              }
              advance(step + 1)
            }}
          >
            Дальше
          </button>
        </>
      ) : (
        <>
          <label>
            Название
            <input value={title} onChange={(e) => name(e.target.value)} maxLength={150} />
          </label>
          <label>
            Дата матча
            <input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
          </label>
          <div className="cols">
            {[0, 1].slice(0, solo ? 1 : 2).map((i) => (
              <label key={i}>
                Соперник {i + 1}
                <input
                  maxLength={80}
                  value={opponents[i] || ""}
                  onChange={(e) =>
                    aliases([0, 1].map((j) => (i === j ? e.target.value : opponents[j] || "")))
                  }
                />
              </label>
            ))}
          </div>
          <p>Проверим запись заново. Ваши правки розыгрышей и счет останутся.</p>
          <button className="btn gold" disabled={busy} onClick={run}>
            {busy ? "Запускаем…" : "Обновить разбор"}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
type Props = {
  note: string
  error: string
  sending: number | null
  name: string
  retry: () => void
  cancel: () => void
  close: () => void
}
export function Upload({ note, error, sending, name, retry, cancel, close }: Props) {
  return (
    <Modal close={close}>
      <h2 id="modal-heading">{sending === null ? "Загрузка прервалась" : "Загрузка матча"}</h2>
      <p className="fileName">{name}</p>
      {sending !== null ? (
        <>
          <Meter label={note || (sending === 1 ? "Проверяем файл" : "Загружаем видео")} value={sending} />
          <small>Оставьте вкладку открытой до конца загрузки. Разбор начнется сам.</small>
          <div className="transferActions row spread">
            <button disabled={sending === 1} onClick={cancel}>
              Отменить
            </button>
            <button onClick={close} className="btn">
              Свернуть
            </button>
          </div>
        </>
      ) : (
        <button className="btn gold" onClick={retry}>
          Выбрать видео
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}
