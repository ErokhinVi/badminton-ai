"use client"
import Link from "next/link"
import { Breakable } from "@/components/ui/breakable"
import { AnimatedGroup } from "@/components/ui/animated-group"
import { useSearchParams } from "next/navigation"
import { useEffect, useState } from "react"
import { Upload, Trash, ListFilter, Film, Play, Plus } from "lucide-react"
import { Game, matchInfo, matchTitle, format, matchURL, working, pct, stamp } from "@/data/game"
import { points, repetitions, t } from "@/data/ru"
import { api } from "@/data/api"
import { changed } from "@/data/tabs"
import { Modal } from "./common"
import { Select } from "./select"
import { Report } from "./report"
import { useApp } from "./shell"
import { Job, CourtPreview } from "./progress"
import { MatchOptions, Identity } from "./identity"

function Card({ m }: { m: Game }) {
  const s = m.summary
  const preview = !["preparing", "error"].includes(m.status)
  const image = "/cover?at=" + (m.config?.at ?? "preview")
  return (
    <Link href={matchURL(m.id)} className="matchCard">
      <div className={s?.repetitions ? "poster trainingCover" : "poster"}>
        {preview ? (
          <img loading="lazy" src={"/api/matches/" + m.id + image} alt="" />
        ) : working(m) ? (
          <CourtPreview />
        ) : (
          <Film size={44} strokeWidth={1.5} />
        )}
        {m.status === "ready" && (
          <i className="cardPlay">
            <Play fill="currentColor" size={20} />
          </i>
        )}
        <span>{stamp(m.duration)}</span>
      </div>
      <div className="stack">
        <h3><Breakable text={matchTitle(m)} /></h3>
        {m.status === "ready" && s ? (
          <div className="summaryLine">
            {s.repetitions ? repetitions(s.repetitions)
              : s.labelled && s.scores.length ? (
                <span title={s.estimated ? "Счет по видео" : undefined} className="cardScores">
                  {!!s.estimated && <span className="sr-only">Предварительный счет </span>}
                  {s.scores.map((g, i) => <span key={g.game}>{!i && s.estimated ? "≈ " : ""}{g.score.join(":")}</span>)}
                </span>
              ) : points(s.count)}
          </div>
        ) : <Job m={m} compact />}
        <small>
          <span>{m.repeated ? "Копия, " : ""}{matchInfo(m)}</span>
          {s?.result && m.config?.me != null && (
            <span className={s.result}>{s.result === "won" ? "Победа" : "Поражение"}</span>
          )}
        </small>
      </div>
    </Link>
  )
}
export function Matches() {
  const { matches, upload, partials, discard } = useApp()
  const [abandon, confirm] = useState<string>()
  const [filter, set] = useState(0),
    [asc, flip] = useState(false)
  const categories = ["Все", "Пары", "Одиночка"]
  if (matches.some((m) => m.summary?.repetitions)) categories.push("Тренировки")
  const selection = categories[filter] ? filter : 0
  const list = matches
    .filter(
      (m) =>
        !selection ||
        (selection === 3 ? !!m.summary?.repetitions : m.config?.players.length === (selection === 2 ? 2 : 4)),
    )
    .sort((a, b) => Number(working(b)) - Number(working(a)) || (asc ? 1 : -1) * a.date.localeCompare(b.date))
  const primary = list.filter((m) => !m.repeated)
  const copies = list.filter((m) => m.repeated)
  return (
    <>
      {!!partials.length && (
        <div className="resume stack">
          {partials.map((file) => (
            <div className="row spread wrap" key={file.id}>
              <button className="inline" onClick={upload}>
                <Upload size={20} />
                Продолжить загрузку {pct(file.offset, file.size)} из{" "}
                {(file.size / 1024 ** 2).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} МБ
              </button>
              <button className="icon danger" onClick={() => confirm(file.id)} aria-label="Отменить загрузку">
                <Trash size={20} />
              </button>
            </div>
          ))}
          <small>Выберите тот же файл. Загруженную часть храним сутки.</small>
        </div>
      )}
      {abandon && (
        <Modal close={() => confirm(undefined)}>
          <h2 id="modal-heading">Отменить загрузку?</h2>
          <p>В следующий раз файл придется загрузить целиком.</p>
          <button
            className="btn danger"
            onClick={() => {
              discard(abandon)
              confirm(undefined)
            }}
          >
            Отменить загрузку
          </button>
          <button onClick={() => confirm(undefined)}>Оставить</button>
        </Modal>
      )}
      {!matches.length ? (
        <section className="empty enter">
          <div className="stack">
            <h1>Ваш первый матч</h1>
            <p>Перетащите запись сюда</p>
            <div className="stack emptyAction">
              <button className="btn gold" onClick={upload}>
                <Upload size={22} />
                Выбрать видео
              </button>
              <small>MP4 или MOV до 4 ГБ</small>
            </div>
          </div>
          <Link className="sampleLink" href="/#example">
            <img src="/0.webp" alt="Парный матч на корте" />
            <span>
              <Play fill="currentColor" size={17} /> Смотреть пример
            </span>
          </Link>
        </section>
      ) : (
        <>
          <div className="row spread wrap libraryHead">
            <div>
              <h1>Мои матчи</h1>
            </div>
            {matches.length > 1 && (
              <div className="row spread libraryFilters">
                <Select labels={categories} value={selection} onChange={set} />
                <button
                  className="inline sort"
                  aria-label="Изменить порядок"
                  title={asc ? "Сначала старые" : "Сначала новые"}
                  aria-pressed={asc}
                  onClick={() => flip(!asc)}
                >
                  <ListFilter size={20} />
                  <span>{asc ? "Сначала старые" : "Сначала новые"}</span>
                </button>
              </div>
            )}
          </div>
          <AnimatedGroup className="matches" preset="fade">
            {(primary.length ? primary : list).map((m) => (
              <Card key={m.id} m={m} />
            ))}
          </AnimatedGroup>
          {!!primary.length && !!copies.length && (
            <details className="copies">
              <summary>
                Копии записей <span className="metaCount">{copies.length}</span><Plus size={16} aria-hidden />
              </summary>
              <AnimatedGroup className="matches" preset="fade">
                {copies.map((m) => (
                  <Card key={m.id} m={m} />
                ))}
              </AnimatedGroup>
            </details>
          )}
          {!list.length && <p>Нет матчей в этом формате</p>}
        </>
      )}
      <details className="filmAdvice">
        <summary>Как снимать матч <Plus size={16} aria-hidden /></summary>
        {t.rules.map((s) => (
          <p key={s}>{s}</p>
        ))}
        <small>Получите согласие игроков на загрузку. Запись останется на сервере Потока.</small>
      </details>
    </>
  )
}

export function Match() {
  const { matches, refresh, upload, accept } = useApp()
  const [current, detail] = useState<Game>(),
    [error, fail] = useState(""),
    [confirm, ask] = useState(false),
    [busy, wait] = useState(false)
  const id = useSearchParams().get("id")
  const meta = matches.find((g) => g.id === id)
  const wantsReport = meta?.status === "ready"
  const data =
    meta &&
    current?.id === id &&
    (!meta.revision || !current.report || meta.revision === current.report.revision)
      ? current
      : undefined
  const game = meta
  const [attempt, again] = useState(0)
  useEffect(() => {
    let stale = false
    fail("")
    if (!id) {
      fail("Выберите запись в списке матчей.")
      return
    }
    if (!meta) {
      detail(undefined)
      fail("Матч не найден. Возможно, его удалили.")
      return
    }
    if (!wantsReport) {
      detail(undefined)
      return
    }
    if (data?.report && data.id === id) return
    api<Game>("/matches/" + encodeURIComponent(id))
      .then((g) => {
        if (!stale) {
          detail(g)
          accept(g)
        }
      })
      .catch((e) => {
        if (!stale) fail(e.message)
      })
    return () => {
      stale = true
    }
  }, [id, wantsReport, attempt, accept, meta?.revision, !!meta])
  function save(g: Game) {
    detail(g)
    accept(g)
  }
  async function retry() {
    wait(true)
    fail("")
    try {
      save(await api<Game>("/matches/" + game!.id + "/retry", "POST"))
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function remove() {
    wait(true)
    try {
      await api("/matches/" + game!.id, "DELETE")
      changed("matches")
      location.replace("/app/")
    } catch (e) {
      fail((e as Error).message)
      ask(false)
      wait(false)
    }
  }
  const ready = game?.status === "ready"
  const canChoose = !!game?.config?.players.length
  const workingView = game && working(game)
  const review = ready && data?.report && !(data.report.practice && !data.report.rallies.length)
  return (
    <>
      {!review && game && <div className="row spread controls">
        <Link className="inline" href="/app/">
          Все матчи
        </Link>
        {game && ready && data?.report && (
          <>
            {canChoose && <MatchOptions game={data} saved={save} person />}
            <MatchOptions game={data} saved={save} />
          </>
        )}
        {game && (
          <button
            aria-label="Удалить матч"
            title="Удалить матч"
            className="icon danger"
            onClick={() => ask(true)}
          >
            <Trash size={20} />
          </button>
        )}
      </div>}
      {game?.shared === 1 && (
        <div className="notice row spread wrap">
          Открыт доступ к клипу
          <button
            className="txt"
            onClick={async () => {
              try {
                await api("/matches/" + game.id + "/share", "DELETE")
                await refresh()
              } catch (e) {
                fail((e as Error).message)
              }
            }}
          >
            Отозвать ссылку
          </button>
        </div>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            className="txt"
            onClick={() => {
              detail(undefined)
              again((i) => i + 1)
              refresh()
            }}
          >
            Повторить
          </button>
        </p>
      )}
      {!game || (ready && !data?.report) ? (
        !error && <p role="status">Открываем запись…</p>
      ) : ready && data?.report ? (
        <>
          {game.error && <p role="alert">{game.error}</p>}
          {!!game.repeated && <small>Это копия. В «Прогрессе» матч учтен один раз.</small>}
          {!canChoose && !data.report.practice && (
            <p className="notice">
              Корт виден не целиком. Чтобы увидеть позиции игроков, уточните границы в настройках матча.
            </p>
          )}
          <Report
            key={game.id}
            m={{ ...data, ...game, report: data.report }}
            saved={save}
            actions={<>
              {canChoose && <MatchOptions game={data} saved={save} person />}
              <MatchOptions game={data} saved={save} remove={() => ask(true)} />
            </>}
            pairSettings={<MatchOptions game={data} saved={save} changePair />}
          />
        </>
      ) : (
        <section className={"work enter" + (canChoose && workingView ? " hasFrame" : "")}>
          <div className="stack">
            <h1><Breakable text={game.title} /></h1>
            <small>{[stamp(game.duration), format(game)].filter(Boolean).join(", ")}</small>
            <Job m={game} />

            {!workingView &&
              (game.stage === "Ошибка подготовки" ? (
                <button className="btn gold" onClick={upload}>
                  Загрузить другое видео
                </button>
              ) : (
                <button className="btn gold" disabled={busy} onClick={retry}>
                  Повторить разбор
                </button>
              ))}
            <Link className="inline txt" href="/app/">
              К списку матчей
            </Link>
          </div>
          {workingView && canChoose && <Identity inline game={game} saved={save} key={game.id} />}
        </section>
      )}
      {confirm && (
        <Modal close={() => ask(false)}>
          <h2 id="modal-heading">Удалить матч и видео?</h2>
          <p>Ссылки на клипы перестанут работать.</p>
          <button className="btn danger" disabled={busy} onClick={remove}>
            Удалить
          </button>
          <button onClick={() => ask(false)}>Отмена</button>
        </Modal>
      )}
    </>
  )
}
