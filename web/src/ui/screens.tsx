"use client"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useEffect, useState } from "react"
import {
  ArrowRight,
  ArrowLeft,
  UploadSimple,
  Trash,
  ArrowsDownUp,
  FilmStrip,
} from "@phosphor-icons/react/ssr"
import { Game, matchInfo, format, matchURL, working, pct, score, stamp, today, Summary } from "@/data/game"
import { points, t } from "@/data/ru"
import { api } from "@/data/api"
import { changed } from "@/data/tabs"
import { Select, Modal } from "./common"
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
      <div className="poster">
        {preview ? (
          <img loading="lazy" src={"/api/matches/" + m.id + image} alt="" />
        ) : working(m) ? (
          <CourtPreview />
        ) : (
          <FilmStrip size={44} weight="light" />
        )}
        <span>{stamp(m.duration)}</span>
      </div>
      <div className="stack">
        {(!!m.repeated || matchInfo(m)) && (
          <small>{[!!m.repeated && "Копия", matchInfo(m)].filter(Boolean).join(" · ")}</small>
        )}
        <h3>{m.title}</h3>
        {m.status === "ready" && s ? (
          <div className="summaryLine">
            <b>{s.labelled ? score(s) : points(s.count)}</b>
            {s.labelled > 0 && <small>{points(s.count)}</small>}
          </div>
        ) : (
          <Job m={m} compact />
        )}
      </div>
      <ArrowRight size={24} />
    </Link>
  )
}
export function Matches() {
  const { matches, upload, partials, discard } = useApp()
  const [abandon, confirm] = useState<string>()
  const [filter, set] = useState(0),
    [asc, flip] = useState(false)
  const current = matches.filter((m) => !m.repeated && m.summary && m.date >= today(30))
  const total = (key: "count" | "won" | "labelled") =>
    current.reduce((s, m) => s + (m.summary?.[key] || 0), 0)
  const list = matches
    .filter((m) => !filter || m.config?.players.length === (filter === 2 ? 2 : 4))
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
                <UploadSimple size={20} />
                Продолжить загрузку · {pct(file.offset, file.size)} из{" "}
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
          <h2 id="modal-heading">Отменить загрузку ?</h2>
          <p>Если решите загрузить это видео позже, придется начать с начала.</p>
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
            <p>
              Выберите запись с телефона или перетащите файл сюда. Найдем корт и разделим игру на розыгрыши.
            </p>
            <div className="stack emptyAction">
              <button className="btn gold" onClick={upload}>
                <UploadSimple size={22} />
                Выбрать видео
              </button>
              <small>MP4 или MOV до 4 ГБ. С согласия участников.</small>
            </div>
            <Link className="inline txt" href="/#example">
              Посмотреть пример
            </Link>
          </div>
          <img src="/0.webp" alt="Парный матч на корте" />
        </section>
      ) : (
        <>
          <div className="row spread wrap libraryHead">
            <div>
              <h1>Мои матчи</h1>
              {!!current.length && (
                <p className="month">
                  За 30 дней {points(total("count"))}
                  {total("labelled") > 0 &&
                    ", " +
                      pct(total("won"), total("labelled")) +
                      " побед из " +
                      total("labelled") +
                      " отмеченных"}
                </p>
              )}
            </div>
            {matches.length > 1 && (
              <div className="row spread libraryFilters">
                <Select labels={["Все", "Пары", "Одиночка"]} value={filter} onChange={set} />
                <button className="inline sort" aria-label="Изменить порядок" onClick={() => flip(!asc)}>
                  <ArrowsDownUp size={20} />
                  <span>{asc ? "Сначала старые" : "Сначала новые"}</span>
                </button>
              </div>
            )}
          </div>
          <div className="matches enter">
            {(primary.length ? primary : list).map((m) => (
              <Card key={m.id} m={m} />
            ))}
          </div>
          {!!primary.length && !!copies.length && (
            <details className="copies">
              <summary>Копии записей · {copies.length}</summary>
              <div className="matches enter">
                {copies.map((m) => (
                  <Card key={m.id} m={m} />
                ))}
              </div>
            </details>
          )}
          {!list.length && <p>Нет матчей в этом формате</p>}
        </>
      )}
      <details className="filmAdvice">
        <summary>Как снимать матч</summary>
        {t.rules.map((s) => (
          <p key={s}>{s}</p>
        ))}
        <small>Загружайте записи с согласия участников. Файл останется на сервере приложения.</small>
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
  return (
    <>
      <div className="row spread controls">
        <Link className="inline" href="/app/">
          <ArrowLeft />
          Матчи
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
      </div>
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
          {!!game.repeated && <small>Вы открыли копию. В прогрессе этот матч учтен один раз.</small>}
          {!canChoose && (
            <p className="notice">
              Корт виден не полностью. Посмотрите видео и найденные отрезки. Для карты позиций уточните
              границы в настройках матча.
            </p>
          )}
          <Report key={game.id} m={{ ...data, ...game, report: data.report }} saved={save} />
        </>
      ) : (
        <section className={"work enter" + (canChoose && workingView ? " hasFrame" : "")}>
          <div className="stack">
            <h1>{game.title}</h1>
            <small>{[stamp(game.duration), format(game)].filter(Boolean).join(" / ")}</small>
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
          <h2 id="modal-heading">Удалить матч и видео ?</h2>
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
export function Progress() {
  const { matches } = useApp(),
    [period, set] = useState(1)
  const games = matches
    .filter(
      (m) =>
        !m.repeated &&
        m.status === "ready" &&
        m.summary &&
        (period === 2 || m.date >= today([30, 90][period])),
    )
    .reverse()
    .sort((a, b) => a.date.localeCompare(b.date))
  const metrics: [string, string, (s: Summary) => number | null][] = [
    ["Победы в отмеченных розыгрышах", "%", (s) => (s.labelled ? (100 * s.won) / s.labelled : null)],
    ["Розыгрыш в среднем", " с", (s) => s.avgSeconds ?? null],
    ["Проигрыши из задней трети", "%", (s) => (s.mappedLost ? (100 * s.rearLost) / s.mappedLost : null)],
    ["Пара друг за другом", "%", (s) => (s.front + s.side ? (100 * s.front) / (s.front + s.side) : null)],
  ]
  return (
    <>
      <h1>Прогресс</h1>
      <Select labels={["Месяц", "Три месяца", "Все время"]} value={period} onChange={set} />
      {games.length < 3 ? (
        <section className="stack">
          <h2>Для сравнения нужно три матча</h2>
          <p>
            В этом периоде разобрано {games.length} из 3.
            {matches.some((m) => m.repeated) && " Повторные загрузки учитываются один раз."}
          </p>
          <Link className="inline txt" href="/app/">
            Мои матчи <ArrowRight />
          </Link>
        </section>
      ) : (
        <div className="cols">
          {metrics.map(([name, unit, metric], i) => {
            const data = games.flatMap((g) => {
              const n = metric(g.summary!)
              return n === null ? [] : [{ g, n }]
            })
            const max = unit === "%" ? 100 : Math.max(...data.map((x) => x.n), 1)
            const diff = data.length > 1 ? +(data.at(-1)!.n - data.at(-2)!.n).toFixed(1) : null
            return (
              <section className="panel stack" key={name}>
                <h3>{name}</h3>
                {diff !== null && (
                  <p>
                    {diff > 0 ? "+" : ""}
                    {diff.toLocaleString("ru-RU")} {unit === "%" ? "п. п." : "с"} к прошлому матчу с данными
                  </p>
                )}
                {data.length ? (
                  <div className="graph">
                    {data.map(({ g, n }) => (
                      <Link key={g.id} title={g.title} href={matchURL(g.id)}>
                        <b>
                          {n.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}
                          {unit}
                        </b>
                        <div>
                          <i style={{ transform: "scaleY(" + n / max + ")" }} />
                        </div>
                        <small>{g.date.slice(5).split("-").reverse().join(".")}</small>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <p>
                    {i === 3
                      ? "Нужны позиции обоих партнеров"
                      : i === 1
                        ? "Нет данных о длине розыгрышей"
                        : i === 2
                          ? "Нужны проигранные розыгрыши с видимой позицией в конце."
                          : "Отметьте исходы в отчете"}
                  </p>
                )}
              </section>
            )
          })}
        </div>
      )}
    </>
  )
}
