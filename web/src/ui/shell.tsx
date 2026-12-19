"use client"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { createContext, useCallback, useContext, useEffect, useState, useRef, ReactNode } from "react"
import { ChartLine, CircleUserRound, Clapperboard, Upload as UploadIcon, X } from "lucide-react"
import { Game, User, working, matchURL } from "@/data/game"
import { api, ApiError } from "@/data/api"
import { send } from "@/data/transfer"
import { changed, watchTabs } from "@/data/tabs"
import { t } from "@/data/ru"
import { Brand } from "./common"
import { Upload } from "./upload"
import { Meter } from "./progress"
import Loading from "@/app/app/loading"

type PartialUpload = { id: string; size: number; offset: number; updated: number }
type API = {
  partials: PartialUpload[]
  discard: (id: string) => Promise<void>
  matches: Game[]
  profile: User
  refresh: () => Promise<void>
  upload: () => void
  save: (p: User) => Promise<boolean>
  exit: (clear: boolean) => void
  accept: (g: Game) => void
}
const context = createContext<API | null>(null)
export const useApp = () => useContext(context)!
export function Shell({ children }: { children: ReactNode }) {
  const [profile, set] = useState<User>(),
    [matches, list] = useState<Game[]>(),
    [failure, fail] = useState(""),
    [drag, setDrag] = useState(false)
  const [partials, pending] = useState<PartialUpload[]>([])
  const [note, update] = useState("")
  const [duplicate, inform] = useState(false)
  useEffect(() => {
    if (!duplicate) return
    const timer = window.setTimeout(() => inform(false), 5000)
    return () => window.clearTimeout(timer)
  }, [duplicate])
  const [sending, progress] = useState<number | null>(null),
    [transferError, issue] = useState(""),
    [name, setName] = useState(""),
    [modal, show] = useState(false)
  const chooser = useRef<HTMLInputElement>(null),
    mini = useRef(false),
    abort = useRef<AbortController | null>(null),
    count = useRef(0)
  const path = usePathname(),
    router = useRouter()
  const handle = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) location.replace("/login/")
    else fail((err as Error).message)
  }, [])
  const accept = useCallback((game: Game) => {
    const meta = { ...game, report: undefined }
    count.current++
    list((old) =>
      old?.some((g) => g.id === meta.id)
        ? old.map((g) => (g.id === meta.id ? { ...g, ...meta } : g))
        : [meta, ...(old || [])],
    )
  }, [])
  const [connection, offline] = useState("")
  const refresh = useCallback(async () => {
    const seq = ++count.current
    try {
      const games = await api<Game[]>("/matches")
      if (seq === count.current) {
        list(games)
        offline("")
      }
    } catch (e) {
      if (seq === count.current) {
        if (e instanceof ApiError && e.status === 401) handle(e)
        else offline((e as Error).message)
      }
    }
  }, [handle])
  useEffect(() => {
    api<User>("/me").then(set).catch(handle)
  }, [handle])
  useEffect(() => {
    refresh()
  }, [refresh, path])
  useEffect(() => {
    const stop = watchTabs((change) => {
      if (change === "matches") {
        refresh()
        return
      }
      // A different session must never reuse the previous profile, player
      // or pending upload, even when both tabs are currently visible.
      abort.current?.abort()
      set(undefined)
      location.replace("/login/")
    })
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) {
        set(undefined)
        location.reload()
      }
    }
    window.addEventListener("pageshow", restored)
    return () => {
      stop()
      window.removeEventListener("pageshow", restored)
    }
  }, [refresh])
  const active = !!matches?.some(working)
  useEffect(() => {
    let timer: number | undefined,
      polling = false
    const poll = async () => {
      if (polling) return
      if (document.hidden) return
      polling = true
      await refresh()
      polling = false
      if (!stale && active) timer = window.setTimeout(poll, 1800)
    }
    let stale = false
    const resume = () => {
      clearTimeout(timer)
      poll()
    }
    if (active) timer = window.setTimeout(poll, 1400)
    document.addEventListener("visibilitychange", resume)
    window.addEventListener("online", resume)
    return () => {
      stale = true
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", resume)
      window.removeEventListener("online", resume)
    }
  }, [active, refresh])
  const transferring = sending !== null
  useEffect(() => {
    if (transferring || path !== "/app/") return
    let stale = false
    const load = () =>
      api<PartialUpload[]>("/uploads")
        .then((items) => {
          if (!stale) pending(items)
        })
        .catch(() => {})
    load()
    window.addEventListener("online", load)
    return () => {
      stale = true
      window.removeEventListener("online", load)
    }
  }, [transferring, path])
  async function discard(id: string) {
    try {
      await api("/uploads/" + id, "DELETE")
      pending((old) => old.filter((item) => item.id !== id))
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) pending((old) => old.filter((item) => item.id !== id))
      else handle(e)
    }
  }
  useEffect(() => {
    if (!transferring) return
    const warn = (e: BeforeUnloadEvent) => {
      if (abort.current?.signal.aborted) return
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [transferring])
  function upload() {
    if (abort.current) {
      mini.current = false
      show(true)
    } else chooser.current?.click()
  }
  function dismiss() {
    mini.current = true
    show(false)
  }
  async function start(f: File) {
    if (abort.current) {
      upload()
      return
    }
    if (!profile) return
    update("")
    setDrag(false)
    inform(false)
    setName(f.name)
    fail("")
    issue("")
    show(true)
    mini.current = false
    if (!/\.(mp4|mov)$/i.test(f.name) || f.size > 4 * 1024 ** 3 || !f.size) {
      issue(!f.size ? "Файл пуст. Выберите другое видео."
        : f.size > 4 * 1024 ** 3 ? "Файл больше 4 ГБ. Разделите запись на части."
          : "Выберите видео в формате MP4 или MOV.")
      return
    }
    const ac = new AbortController()
    abort.current = ac
    progress(0)
    try {
      const g = await send(
        f,
        (n, msg) => {
          progress(n)
          update(msg || "")
        },
        ac.signal,
        profile.email,
        () => inform(true),
      )
      if (ac.signal.aborted) {
        await refresh()
        return
      }
      accept(g)
      changed("matches")
      show(false)
      if (!mini.current) router.push(matchURL(g.id))
    } catch (e) {
      if (!ac.signal.aborted) {
        if (e instanceof ApiError && e.status === 401) handle(e)
        else {
          issue((e as Error).message)
          show(true)
        }
      }
    } finally {
      abort.current = null
      progress(null)
    }
  }
  async function save(p: User) {
    const { email, ...body } = p
    try {
      set(await api<User>("/me", "PATCH", body))
      fail("")
      return true
    } catch (e) {
      handle(e)
      return false
    }
  }
  async function exit(clear: boolean) {
    try {
      abort.current?.abort()
      await api(clear ? "/me" : "/logout", clear ? "DELETE" : "POST")
      changed("session")
      set(undefined)
      location.replace("/login/")
    } catch (e) {
      handle(e)
    }
  }
  if (!profile || !matches)
    return (
      <main className="limit app">
        {failure || connection ? (
          <p role="alert">
            {failure || connection}{" "}
            <button className="btn" onClick={() => location.reload()}>
              Повторить
            </button>
          </p>
        ) : (
          <Loading />
        )}
      </main>
    )
  return (
    <context.Provider
      value={{
        matches,
        profile,
        refresh,
        upload,
        exit,
        save,
        accept,
        partials: transferring ? [] : partials,
        discard,
      }}
    >
      <div
        className="workspace"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault()
            if (!document.querySelector("dialog[open]")) setDrag(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          if (!document.querySelector("dialog[open]") && e.dataTransfer.files[0]) {
            if (e.dataTransfer.files.length > 1) fail("Перетащите одно видео.")
            else start(e.dataTransfer.files[0])
          }
        }}
      >
        <input
          hidden
          ref={chooser}
          type="file"
          accept=".mp4,.mov,video/mp4,video/quicktime"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) start(file)
            e.target.value = ""
          }}
        />
        <header className="top">
          <div className="limit row">
            <Brand />
            <nav aria-label="Приложение">
              {[Clapperboard, ChartLine, CircleUserRound].map((Icon, i) => {
                const href = ["/app/", "/app/progress/", "/app/profile/"][i],
                  active = i === 0 ? !/progress|profile/.test(path) : path.includes(href.slice(0, -1))
                return (
                  <Link key={href} href={href} aria-current={active ? "page" : undefined}>
                    <Icon strokeWidth={active ? 2.45 : 1.9} size={21} />
                    {t.nav[i]}
                  </Link>
                )
              })}
            </nav>
            <button className="btn gold upload" aria-label={t.upload} onClick={upload}>
              <UploadIcon size={19} />
              <span>{transferring ? Math.floor(sending * 100) + "%" : t.upload}</span>
            </button>
            <Link
              className="avatar"
              href="/app/profile/"
              aria-label={t.nav[2]}
              style={profile.photo ? { backgroundImage: "url(" + profile.photo + ")" } : {}}
            >
              {!profile.photo && <span aria-hidden="true">{profile.name[0]?.toLocaleUpperCase()}</span>}
            </Link>
          </div>
        </header>
        <main className="app limit stack">
          {duplicate && (
            <div role="status" className="notice">
              Этот матч уже загружен. Открыли сохраненную запись.
            </div>
          )}
          {connection && (
            <div className="row spread" role="alert">
              {connection}
              <button className="inline" onClick={refresh}>
                Повторить
              </button>
            </div>
          )}
          {failure && (
            <div className="row spread" role="alert">
              {failure}
              <button aria-label="Закрыть сообщение" className="icon" onClick={() => fail("")}>
                <X size="1em" />
              </button>
            </div>
          )}
          {!modal && transferring && (
            <button className="notice" onClick={upload}>
              <Meter label={note || "Загрузка видео"} value={sending} compact />
            </button>
          )}
          {children}
        </main>
        {drag && (
          <div className="drag center">
            <h2>Отпустите файл, чтобы загрузить видео</h2>
          </div>
        )}
        {modal && (
          <Upload
            note={note}
            name={name}
            error={transferError}
            sending={sending}
            retry={upload}
            cancel={() => {
              abort.current?.abort()
              dismiss()
            }}
            close={dismiss}
          />
        )}
      </div>
    </context.Provider>
  )
}
