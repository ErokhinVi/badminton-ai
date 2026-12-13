// Источник данных «сервер»: fetch к /api с cookie сессии.
import { ApiError, env, type DataSource, type UploadHandle, type UploadMeta } from "./source";
import type { CodeRequested, MatchReport, MatchSummary, ProgressPoint, SetupFrame, SetupIn, User } from "./types";

const hasCyrillic = (s: string) => /[а-яё]/i.test(s);

/** Текст ошибки для человека. Русский текст сервера оставляем, остальное заменяем своим. */
export function errorText(status: number, detail?: string): string {
  if (detail && hasCyrillic(detail)) return detail;
  if (status === 0) return "Нет связи с сервером. Проверьте интернет и попробуйте еще раз";
  if (status === 401) return "Нужно войти заново";
  if (status === 403) return "Этот матч доступен только владельцу";
  if (status === 404) return "Не нашли. Возможно, матч удалили";
  if (status === 409) return "Матч сейчас в другом состоянии. Обновите страницу";
  if (status === 413) return "Файл слишком большой";
  if (status === 415) return "Это не видео. Нужен файл MP4 или MOV";
  if (status === 429) return "Слишком много попыток. Подождите минуту";
  if (status >= 500) return "Сервер ответил ошибкой. Попробуйте чуть позже";
  return "Что-то не так с запросом. Проверьте данные";
}

function detailOf(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const d = (body as { detail?: unknown }).detail;
  if (typeof d === "string") return d;
  // ошибки валидации FastAPI: [{msg: "..."}]
  if (Array.isArray(d) && d[0] && typeof d[0].msg === "string") return d[0].msg;
  return undefined;
}

/** Ответ GET /api/matches/{id} до готовности может прийти без полей отчета: дополняем пустыми. */
export function normalizeReport(x: MatchReport): MatchReport {
  return {
    ...x,
    example: x.example ?? false,
    progress: x.progress ?? null,
    stage: x.stage ?? null,
    error: x.error ?? null,
    poster: x.poster ?? null,
    games: x.games ?? [],
    won: x.won ?? null,
    minutes: x.minutes ?? null,
    video: x.video ?? null,
    names: x.names ?? {},
    coverage: x.coverage ?? null,
    rallies: x.rallies ?? [],
    stats: x.stats ?? null,
    insights: x.insights ?? [],
    model_info: x.model_info ?? {},
    games_approx: x.games_approx ?? false,
    demo_window: x.demo_window ?? null,
  };
}

export function createApiSource(base = env("NEXT_PUBLIC_API_BASE") ?? ""): DataSource {
  const root = base.replace(/\/$/, "");

  async function req<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
    const { json, ...rest } = init;
    let res: Response;
    try {
      res = await fetch(root + path, {
        credentials: "include",
        ...rest,
        headers: { Accept: "application/json", ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...rest.headers },
        body: json !== undefined ? JSON.stringify(json) : rest.body,
      });
    } catch {
      throw new ApiError(0, errorText(0));
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) throw new ApiError(res.status, errorText(res.status, detailOf(body)));
    return body as T;
  }

  function upload(file: File, meta: UploadMeta, onProgress: (sent: number, total: number) => void): UploadHandle {
    const xhr = new XMLHttpRequest();
    const promise = new Promise<MatchSummary>((resolve, reject) => {
      // поля до файла: сервер, читающий поток, узнает название раньше, чем придет видео
      const form = new FormData();
      form.append("title", meta.title);
      form.append("date", meta.date);
      if (meta.format) form.append("format", meta.format);
      form.append("file", file);
      xhr.open("POST", `${root}/api/matches`);
      xhr.withCredentials = true;
      xhr.setRequestHeader("Accept", "application/json");
      xhr.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : file.size);
      xhr.onload = () => {
        let body: unknown = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          body = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body as MatchSummary);
        else reject(new ApiError(xhr.status, errorText(xhr.status, detailOf(body))));
      };
      xhr.onerror = () => reject(new ApiError(0, errorText(0)));
      xhr.onabort = () => reject(new ApiError(-1, "Загрузка отменена", true));
      xhr.send(form);
    });
    return { promise, abort: () => xhr.abort() };
  }

  return {
    mode: "api",
    async getMe() {
      try {
        return await req<User>("/api/me");
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    requestCode: (email) => req<CodeRequested>("/api/auth/request-code", { method: "POST", json: { email } }),
    verify: (email, code) => req<User>("/api/auth/verify", { method: "POST", json: { email, code } }),
    logout: async () => {
      await req<unknown>("/api/auth/logout", { method: "POST" });
    },
    updateMe: (patch) => req<User>("/api/me", { method: "PATCH", json: patch }),
    listMatches: () => req<MatchSummary[]>("/api/matches"),
    getMatch: async (id) => normalizeReport(await req<MatchReport>(`/api/matches/${encodeURIComponent(id)}`)),
    upload,
    getSetup: (id) => req<SetupFrame>(`/api/matches/${encodeURIComponent(id)}/setup`),
    postSetup: (id, body) => req<MatchSummary>(`/api/matches/${encodeURIComponent(id)}/setup`, { method: "POST", json: body }),
    deleteMatch: async (id) => {
      await req<unknown>(`/api/matches/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    async progress() {
      try {
        const body = await req<ProgressPoint[] | { matches?: ProgressPoint[] }>("/api/progress");
        const list = Array.isArray(body) ? body : body?.matches;
        // формат ручки в контракте не описан: берем ответ, только если он похож на наш
        return Array.isArray(list) && list.every((p) => p && typeof p.id === "string" && typeof p.rallies === "number" && typeof p.won === "number") ? list : null;
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
        throw e;
      }
    },
    media: (url) => (/^(https?:|blob:|data:)/.test(url) ? url : `${root}${url.startsWith("/") ? "" : "/"}${url}`),
  };
}
