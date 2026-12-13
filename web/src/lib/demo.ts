// Источник данных «демо»: готовые отчеты примеров из public/demo/ без сервера.
// Только чтение: входа, загрузки и настройки здесь нет.
import { ApiError, env, type DataSource } from "./source";
import { normalizeReport } from "./api";
import type { MatchReport, MatchSummary } from "./types";

export const DEMO_READ_ONLY = "В демо загрузка недоступна";

export type DemoData = { index: MatchSummary[]; reports: Record<string, MatchReport> };

/** Относительный адрес (m2.mp4) лежит в папке demo, абсолютный (/media/...) считаем от корня сайта. */
export function demoMediaUrl(url: string, basePath: string): string {
  if (/^(https?:|blob:|data:)/.test(url)) return url;
  return url.startsWith("/") ? `${basePath}${url}` : `${basePath}/demo/${url}`;
}

async function getJson<T>(url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new ApiError(0, "Не получилось загрузить примеры. Проверьте интернет");
  }
  if (!res.ok) throw new ApiError(res.status, res.status === 404 ? "Не нашли. Возможно, ссылка старая" : "Не получилось загрузить примеры");
  return (await res.json()) as T;
}

/** data: встроенные отчеты (артефакт). Без них читаем JSON из public/demo/. */
export function createDemoSource(opts: { basePath?: string; data?: DemoData } = {}): DataSource {
  const basePath = (opts.basePath ?? env("NEXT_PUBLIC_BASE_PATH") ?? "").replace(/\/$/, "");
  const data = opts.data;
  const readOnly = () => {
    throw new ApiError(-2, DEMO_READ_ONLY);
  };

  async function getMatch(id: string): Promise<MatchReport> {
    if (data) {
      const r = data.reports[id];
      if (!r) throw new ApiError(404, "Не нашли. Возможно, ссылка старая");
      return normalizeReport(r);
    }
    if (!/^[\w-]+$/.test(id)) throw new ApiError(404, "Не нашли. Возможно, ссылка старая");
    return normalizeReport(await getJson<MatchReport>(`${basePath}/demo/${id}.json`));
  }

  return {
    mode: "static",
    getMe: async () => null,
    requestCode: async () => readOnly(),
    verify: async () => readOnly(),
    logout: async () => {},
    updateMe: async () => readOnly(),
    listMatches: async () => (data ? data.index : getJson<MatchSummary[]>(`${basePath}/demo/index.json`)),
    getMatch,
    upload: () => readOnly(),
    getSetup: async () => readOnly(),
    postSetup: async () => readOnly(),
    deleteMatch: async () => readOnly(),
    progress: async () => null,
    media: (url) => demoMediaUrl(url, basePath),
  };
}
