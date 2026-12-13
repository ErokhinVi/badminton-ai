import { Game } from "./game"
import { api, ApiError } from "./api"

type Session = {
  id: string
  size: number
  offset: number
  chunkSize: number
  hashes: string[]
  matchId: string | null
}
type Tick = (progress: number, note?: string) => void
const MiB = 1024 ** 2
const interrupted = "Связь прервалась. Выберите тот же файл в течение суток, чтобы продолжить."
const cancelled = () => new DOMException("Загрузка отменена", "AbortError")
const hex = async (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("")

function request<T>(
  url: string,
  method: string,
  signal: AbortSignal,
  body?: FormData | ArrayBuffer | string,
  progress?: (n: number) => void,
  digest?: string,
) {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelled())
      return
    }
    const req = new XMLHttpRequest()
    const abort = () => req.abort()
    req.open(method, "/api" + url)
    if (digest) {
      req.setRequestHeader("X-Chunk-SHA256", digest)
      req.setRequestHeader("Content-Type", "application/octet-stream")
    } else if (typeof body === "string") req.setRequestHeader("Content-Type", "application/json")
    req.responseType = "json"
    // A mobile uplink can take minutes for a block. Timeout inactivity, not transfer duration.
    let timer: number
    function activity() {
      clearTimeout(timer)
      timer = window.setTimeout(() => req.abort(), url.endsWith("/finish") ? 180000 : 65000)
    }
    activity()
    req.upload.onprogress = (e) => {
      activity()
      if (e.lengthComputable) progress?.(e.loaded / e.total)
    }
    req.onprogress = activity
    const lost = () => reject(new ApiError("Нет соединения с сервером.", 0))
    req.onerror = lost
    req.onabort = () => (signal.aborted ? reject(cancelled()) : lost())
    req.onload = () => {
      if (req.status >= 200 && req.status < 300 && req.response?.id) resolve(req.response)
      else
        reject(
          new ApiError(
            typeof req.response?.detail === "string" ? req.response.detail : "Не удалось загрузить видео",
            req.status === 200 ? 0 : req.status,
          ),
        )
    }
    req.onloadend = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
    }
    signal.addEventListener("abort", abort, { once: true })
    req.send(body instanceof ArrayBuffer ? new Uint8Array(body) : body)
  })
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelled())
      return
    }
    const finish = () => {
      clearTimeout(timer)
      window.removeEventListener("online", finish)
      signal.removeEventListener("abort", finish)
      if (signal.aborted) reject(cancelled())
      else resolve()
    }
    const timer = window.setTimeout(finish, ms)
    window.addEventListener("online", finish, { once: true })
    signal.addEventListener("abort", finish, { once: true })
  })
}

export async function send(
  file: File,
  tick: Tick,
  signal: AbortSignal,
  owner: string,
  reused?: () => void,
): Promise<Game> {
  if (file.size <= 16 * MiB || !globalThis.crypto?.subtle) {
    const data = new FormData()
    data.append("file", file)
    return request<Game>("/matches", "POST", signal, data, tick)
  }
  tick(0, "Проверяем запись")
  // Only short samples and one block at a time are held in memory.
  const half = Math.floor(file.size / 2)
  const sample = new Blob([file.slice(0, MiB), file.slice(half, half + MiB), file.slice(-MiB)])
  const fingerprint = await hex(await sample.arrayBuffer())
  const key =
    "badminton.transfer." +
    (await hex(new TextEncoder().encode([owner, file.size, fingerprint].join("|")).buffer))
  let id = ""
  try {
    id = localStorage.getItem(key) || ""
  } catch {
    /* Server-side resume works without storage. */
  }
  if (!/^[a-f0-9]{32}$/.test(id)) id = ""
  function remember(value: string) {
    id = value
    try {
      if (value) localStorage.setItem(key, value)
      else localStorage.removeItem(key)
    } catch {
      /* optional */
    }
  }
  let verified = 0,
    attempt = 0
  const hashes: string[] = []
  let reuse = true
  try {
    transfer: while (true) {
      try {
        const remembered = !!id
        const session = id
          ? await request<Session>("/uploads/" + id, "GET", signal)
          : await request<Session>(
              "/uploads",
              "POST",
              signal,
              JSON.stringify({ name: file.name, size: file.size, fingerprint, reuse }),
            )
        if (!session.matchId) remember(session.id)
        const url = "/uploads/" + session.id
        if (session.size !== file.size || !session.chunkSize) throw new Error("Проверьте выбранное видео.")
        let state = session
        let offset = 0
        while (offset < file.size) {
          if (signal.aborted) throw cancelled()
          const i = offset / state.chunkSize
          const end = Math.min(offset + state.chunkSize, file.size)
          if (offset < state.offset) {
            if (!hashes[i])
              tick(
                offset / file.size,
                state.matchId ? "Сверяем с загруженным матчем" : "Сверяем загруженную часть",
              )
            hashes[i] ??= await hex(await file.slice(offset, end).arrayBuffer())
            if (hashes[i] !== state.hashes[i]) {
              if (session.matchId && reuse) {
                // Three matching samples do not imply an identical movie.
                // Keep the earlier report intact and start a fresh upload.
                remember("")
                reuse = false
                verified = 0
                continue transfer
              }
              throw new Error("Выбран другой файл. Продолжите с исходной записью.")
            }
          } else {
            tick(offset / file.size)
            const block = await file.slice(offset, end).arrayBuffer()
            const digest = (hashes[i] = await hex(block))
            state = await request<Session>(
              url + "?offset=" + offset,
              "PUT",
              signal,
              block,
              (n) => tick((offset + block.byteLength * n) / file.size),
              digest,
            )
            if (state.offset < end || state.hashes[i] !== digest) throw new ApiError(interrupted, 409)
          }
          offset = end
          if (offset > verified) {
            verified = offset
            attempt = 0
          }
        }
        if (signal.aborted) throw cancelled()
        tick(1, session.matchId ? "Открываем матч" : "Проверяем файл")
        const game = await request<Game>(url + "/finish", "POST", signal)
        remember("")
        if (session.matchId && !remembered) reused?.()
        return game
      } catch (err) {
        if (signal.aborted) throw cancelled()
        if (!(err instanceof ApiError)) throw err
        if (err.status === 404 && (id || reuse)) {
          remember("")
          verified = 0
        } else if (![0, 408, 409, 500, 502, 503, 504].includes(err.status) && !(id && err.status === 429))
          throw err
        if (attempt >= 5) throw new Error(interrupted)
        tick(verified / file.size, "Восстанавливаем связь")
        await pause(Math.max(err.status === 429 ? 5000 : 0, 900 * 2 ** attempt++), signal)
      }
    }
  } finally {
    if (signal.aborted && id) {
      const canceled = id
      remember("")
      await api("/uploads/" + canceled, "DELETE").catch(() => {})
    }
  }
}
