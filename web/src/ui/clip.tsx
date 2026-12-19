"use client"
import { useEffect, useRef, useState } from "react"
import { Download, Link2, Share2 } from "lucide-react"
import { api } from "@/data/api"
import { Rally, stamp, timeRange } from "@/data/game"
import { Modal } from "./common"
import { useApp } from "./shell"

export const MAX_BUFFER_SECONDS = 30
export const clipUrl = (base: string, r: Rally) => "/api" + base + "/clip?start=" + r.start + "&end=" + r.end

export async function makeClip(url: string, index: number, start: number, signal: AbortSignal) {
  const res = await fetch(url, { cache: "no-store", signal })
  if (!res.ok) {
    const problem = await res.json().catch(() => null)
    if (typeof problem?.detail === "string") throw new Error(problem.detail)
    throw new Error("Не удалось подготовить клип. Повторите попытку.")
  }
  if (!res.headers.get("content-type")?.startsWith("video/mp4")) throw new Error("Клип недоступен. Попробуйте скачать его еще раз.")
  const data = await res.blob()
  if (!data.size) throw new Error("Запись не загрузилась.")
  const name = "potok-" + (index + 1) + "-" + stamp(start).replace(":", "-") + ".mp4"
  return new File([data], name, { type: "video/mp4" })
}

export function clipFailure(e: unknown) {
  return e instanceof Error && e.name === "Error"
    ? e.message
    : "Загрузка прервалась. Попробуйте скачать клип еще раз."
}
export function saveClip(file: File) {
  const a = document.createElement("a")
  a.href = URL.createObjectURL(file)
  a.download = file.name
  document.body.append(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}

function supportsFiles(file: File) {
  try {
    return typeof navigator.share === "function" && navigator.canShare?.({ files: [file] }) === true
  } catch {
    return false
  }
}

type Props = {
  base: string
  r: Rally
  index: number
  shared: boolean
  close: () => void
}

export function Share({ base, r, index, shared, close }: Props) {
  const { refresh } = useApp()
  const [msg, note] = useState(""),
    [link, set] = useState(""),
    [busy, wait] = useState(false)
  const [downloading, downloadingNow] = useState(false)
  const downloadRequest = useRef<AbortController | null>(null)
  useEffect(() => () => downloadRequest.current?.abort(), [])
  const field = useRef<HTMLInputElement>(null)
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
  const [native, offer] = useState(
    () =>
      r.end - r.start <= MAX_BUFFER_SECONDS &&
      supportsFiles(new File(["x"], "potok.mp4", { type: "video/mp4" })),
  )
  const [file, ready] = useState<File>()
  const url = clipUrl(base, r)

  useEffect(() => {
    if (!native || link || file) return
    // Prepare privately. navigator.share itself must run synchronously on the
    // next tap, and only the user selects a destination in the system sheet.
    const ac = new AbortController()
    makeClip(url, index, r.start, ac.signal)
      .then((result) => {
        if (ac.signal.aborted) return
        if (supportsFiles(result)) ready(result)
        else offer(false)
      })
      .catch(() => {
        if (!ac.signal.aborted) offer(false)
      })
    return () => ac.abort()
  }, [native, url, index, r.start, link, file])

  async function download() {
    if (downloadRequest.current) return
    if (file) {
      saveClip(file)
      return
    }
    const ac = new AbortController()
    downloadRequest.current = ac
    downloadingNow(true)
    note("")
    try {
      const result = await makeClip(url, index, r.start, ac.signal)
      if (!ac.signal.aborted) saveClip(result)
    } catch (e) {
      if (!ac.signal.aborted) note(clipFailure(e))
    } finally {
      downloadingNow(false)
      downloadRequest.current = null
    }
  }
  async function sendFile() {
    if (!file) return
    note("")
    try {
      await navigator.share({ files: [file] })
      close()
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        offer(false)
        note("Не удалось открыть меню. Скачайте клип и отправьте его как файл.")
      }
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      note("Ссылка скопирована")
    } catch {
      field.current?.focus()
      field.current?.select()
      note("Скопируйте выделенную ссылку.")
    }
  }
  async function submit(create: boolean) {
    if (busy) return
    wait(true)
    note("")
    try {
      const res = await api<{ url: string }>(
        base + "/share",
        create ? "POST" : "DELETE",
        create ? { start: r.start, end: r.end } : undefined,
      )
      refresh()
      set(create ? new URL(res.url, location.origin).href : "")
      if (!create) note("Ссылка отозвана")
    } catch (e) {
      note((e as Error).message)
      refresh()
    } finally {
      wait(false)
    }
  }
  return (
    <Modal close={close}>
      <h2 id="modal-heading">Клип {timeRange(r.start, r.end)}</h2>
      {!link &&
        (native ? (
          <button type="button" className="btn gold" onClick={sendFile} disabled={!file || busy}>
            <Share2 size="1em" />
            {file ? "Поделиться MP4" : "Готовим MP4…"}
          </button>
        ) : r.end - r.start <= MAX_BUFFER_SECONDS ? (
          <button className={local ? "btn gold" : "btn"} disabled={downloading || busy} onClick={download}>
            <Download size="1em" />
            {downloading ? "Готовим MP4…" : "Скачать MP4"}
          </button>
        ) : (
          <a className={local ? "btn gold" : "btn"} href={url} download>
            <Download size="1em" />
            Скачать MP4
          </a>
        ))}
      <small>
        {local ? "Ссылка работает только на этом компьютере." : "По ссылке любой сможет скачать этот клип."}
        {!link && shared && " Прежняя ссылка на клип из этого матча перестанет работать."}
      </small>
      {link ? (
        <>
          <input
            ref={field}
            aria-label="Ссылка на клип"
            readOnly
            value={link}
            onFocus={(e) => e.target.select()}
          />
          <button className="btn gold" onClick={copy}>
            Скопировать
          </button>
        </>
      ) : (
        <button
          className={local || native ? "btn" : "btn gold"}
          disabled={busy || downloading}
          onClick={() => submit(true)}
        >
          <Link2 size="1em" />
          Создать ссылку
        </button>
      )}
      {(link || shared) && (
        <button disabled={busy} onClick={() => submit(false)}>
          Отозвать ссылку
        </button>
      )}
      {(busy || msg) && <span role="status">{busy ? "Подготовка…" : msg}</span>}
    </Modal>
  )
}
