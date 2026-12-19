"use client"
import { useState } from "react"
import { Check, Crosshair, Trash, SlidersHorizontal, ScanFace, Scan } from "lucide-react"
import { api } from "@/data/api"
import { Game, Config, today, stamp, format } from "@/data/game"
import { Modal } from "./common"
import { playerColors } from "./court"
import { Calibration } from "./upload"
import { useApp } from "./shell"

type Props = { game: Game; saved: (game: Game) => void }
type Dialog = "person" | "settings" | "court"

export function MatchOptions({
  game,
  saved,
  person = false,
  changePair = false,
  remove,
}: { person?: boolean; changePair?: boolean; remove?: () => void } & Props) {
  const [dialog, open] = useState<Dialog | null>(null)
  const { refresh } = useApp()
  const config = game.config
  const recognized = !!config?.players.length
  const assigned = config?.me != null
  function leave() {
    open(null)
  }
  return (
    <>
      {person ? (
        recognized && (
          <button className={assigned ? "inline person" : "btn identify"} aria-label={assigned ? "Я на кадре" : "Выбрать себя"} title={assigned ? "Я на кадре" : "Выбрать себя"} onClick={() => open("person")}>
            <ScanFace size={20} />
            <span>{assigned ? "Я на кадре" : "Выбрать себя"}</span>
          </button>
        )
      ) : changePair ? (
        <button className="inline txt" onClick={() => open("settings")}>
          Сменить партнера
          <SlidersHorizontal size={19} />
        </button>
      ) : (
        <button
          className="icon"
          aria-label="Настройки матча"
          title="Настройки матча"
          onClick={() => open("settings")}
        >
          <SlidersHorizontal size={22} />
        </button>
      )}
      {dialog && (
        <Modal close={leave}>
          {dialog === "court" ? (
            <Calibration
              game={game}
              done={() => {
                leave()
                refresh()
              }}
            />
          ) : dialog === "person" && recognized ? (
            <Identity
              game={game}
              saved={(m) => {
                saved(m)
                leave()
              }}
            />
          ) : (
            <Settings
              game={game}
              saved={(m) => {
                saved(m)
                leave()
              }}
              adjust={() => open("court")}
              remove={remove ? () => { leave(); remove() } : undefined}
            />
          )}
        </Modal>
      )}
    </>
  )
}

function useSettings({ game, saved }: Props) {
  const [error, fail] = useState(""),
    [busy, set] = useState(false)
  async function save(patch: Partial<Config>) {
    if (busy) return
    set(true)
    fail("")
    try {
      const compact = !!game.report
      const res = await api<Game>("/matches/" + game.id + "/settings?compact=" + compact, "PATCH", {
        ...patch,
        revision: game.report?.revision,
      })
      if (compact && res.report) res.report = { ...game.report, ...res.report }
      saved(res)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      set(false)
    }
  }
  return { error, busy, save }
}
function Settings({ game, saved, adjust, remove }: Props & { adjust: () => void; remove?: () => void }) {
  const c = game.config!
  const { error, busy, save } = useSettings({ game, saved })
  const [title, name] = useState(game.title),
    [date, update] = useState(game.date)
  const [opponents, change] = useState(c.opponents || [])
  const [partner, choosePartner] = useState(c.mate)
  const [rescan, confirm] = useState(false),
    [waiting, queue] = useState(false),
    [issue, message] = useState("")
  if (rescan)
    return (
      <>
        <h2 id="modal-heading">Определить корт заново?</h2>
        <p>
          Счет и ваши правки сохранятся. Если на новом кадре будут другие игроки, выберите себя еще раз.
        </p>
        {issue && <p role="alert">{issue}</p>}
        <button
          className="btn gold"
          disabled={waiting}
          onClick={async () => {
            queue(true)
            message("")
            try {
              saved(
                await api<Game>("/matches/" + game.id + "/analyze", "POST", {
                  automatic: true,
                  revision: game.report?.revision ?? null,
                }),
              )
            } catch (e) {
              message((e as Error).message)
              queue(false)
            }
          }}
        >
          {waiting ? "Запускаем…" : "Найти корт"}
        </button>
        <button disabled={waiting} onClick={() => confirm(false)}>
          Назад
        </button>
      </>
    )
  return (
    <>
      <h2 id="modal-heading">Настройки матча</h2>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          save({ title, date, opponents, ...(partner !== c.mate ? { me: c.me, mate: partner } : {}) })
        }}
      >
        <label>
          Название
          <input value={title} required maxLength={150} onChange={(e) => name(e.target.value)} />
        </label>
        <label>
          Дата матча
          <input type="date" required value={date} max={today()} onChange={(e) => update(e.target.value)} />
        </label>
        {c.mate !== null && (
          <label>
            Партнер на кадре
            <select value={partner ?? ""} onChange={(e) => choosePartner(+e.target.value)}>
              {c.players.map(
                (_, i) =>
                  i !== c.me && (
                    <option key={i} value={i}>
                      Игрок № {i + 1}
                    </option>
                  ),
              )}
            </select>
          </label>
        )}
        {c.me !== null && (
          <div className={c.mate === null ? "stack" : "cols"}>
            {[0, 1].slice(0, c.mate === null ? 1 : 2).map((i) => (
              <label key={i}>
                Соперник {i + 1}
                <input
                  maxLength={80}
                  value={opponents[i] || ""}
                  onChange={(e) =>
                    change(
                      [0, 1]
                        .slice(0, c.mate === null ? 1 : 2)
                        .map((j) => (i === j ? e.target.value : opponents[j] || "")),
                    )
                  }
                />
              </label>
            ))}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="btn gold" disabled={!title.trim() || busy}>
          {busy ? "Сохраняем…" : "Сохранить"}
        </button>
      </form>
      <button className="inline manual" disabled={busy} onClick={() => confirm(true)}>
        <Scan size={20} />
        Определить корт заново
      </button>
      <button className="inline" disabled={busy} onClick={adjust}>
        <Crosshair size={20} />
        Поправить разметку
      </button>
      {remove && (
        <button type="button" className="inline danger" disabled={busy} onClick={remove}>
          <Trash size={18} /> Удалить матч
        </button>
      )}
    </>
  )
}
export function Identity({ game, saved, inline = false }: Props & { inline?: boolean }) {
  const config = game.config!
  const src = "/api/matches/" + game.id + "/frame?at=" + config.at
  const [ratio, measure] = useState(16 / 9)
  const [loaded, showFrame] = useState(false),
    [missing, miss] = useState(false)
  const [next, pick] = useState(config.me)
  const { error, busy, save } = useSettings({ game, saved })
  const picked = busy ? next : config.me
  function select(i: number) {
    if (!busy) {
      pick(i)
      save({ me: i })
    }
  }
  const n = config.players.length
  const colors = playerColors(null, null, n)
  const heading = config.me === null ? "Где вы на кадре?" : "Ваш номер на кадре " + (config.me + 1)
  return (
    <div className="stack identification">
      {inline ? (
        <h3>{config.me === null ? "Игроки на корте" : heading}</h3>
      ) : (
        <h2 id="modal-heading">{heading}</h2>
      )}
      <div className="idFrame" style={{ aspectRatio: ratio, width: "min(100%," + ratio * 41 + "dvh)" }}>
        <img
          src={src}
          alt="Участники матча"
          onError={() => miss(true)}
          onLoad={(e) => {
            measure(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)
            showFrame(true)
          }}
        />
        {!loaded && (
          <span className="frameLoading" role="status">
            {missing ? "Кадр недоступен. Обновите страницу." : "Открываем кадр…"}
          </span>
        )}
        {loaded &&
          config.players.map(([x, y], i) => (
            <button
              type="button"
              className="playerPin"
              disabled={busy}
              key={i}
              style={{ left: x * 100 + "%", top: y * 100 + "%" }}
              aria-label={"На кадре игрок " + (i + 1)}
              aria-pressed={picked === i}
              onClick={() => select(i)}
            >
              <b style={{ background: colors[i] }}>{i + 1}</b>
            </button>
          ))}
      </div>
      <div className="portraits">
        {config.players.map(([x, y], i) => {
          const box = config.boxes?.[i]
          const height = box ? Math.max(0.06, box[3] - box[1]) : 0.34
          const cx = box ? (box[0] + box[2]) / 2 : x
          const cy = box ? box[1] + height * 0.335 : y - height * 0.62
          // Keep the number under the subject when a partner also enters the crop.
          const side = box ? Math.max(height * 0.79, (box[2] - box[0]) * ratio * 1.12) : height * 0.92
          const scale = 1 / side
          return (
            <button
              type="button"
              key={i}
              aria-pressed={picked === i}
              aria-label={"Я игрок " + (i + 1)}
              disabled={busy || !loaded}
              onClick={() => select(i)}
            >
              <span className="crop">
                <img
                  alt=""
                  src={src}
                  style={{
                    width: ratio * scale * 100 + "%",
                    height: scale * 100 + "%",
                    left: (0.5 - cx * ratio * scale) * 100 + "%",
                    top: (0.5 - cy * scale) * 100 + "%",
                  }}
                />
              </span>
              <b style={{ background: colors[i] }}>{i + 1}</b>
              {picked === i && <Check size={18} strokeWidth={2.5} />}
            </button>
          )
        })}
      </div>
      <small role="status">
        {busy
          ? "Сохраняем…"
          : inline
            ? config.me === null
              ? "Выберите себя для советов и личной статистики."
              : "Чтобы изменить выбор, нажмите на другого игрока."
            : format(game) + ", " + stamp(config.at)}
      </small>
      {config.me !== null && !inline && (
        <button type="button" className="inline" disabled={busy} onClick={() => save({ me: null })}>
          Убрать выбор
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
