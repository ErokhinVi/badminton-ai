// Источник данных приложения: сервер (api.ts) или статический демо-набор (demo.ts).
// Выбор через NEXT_PUBLIC_DATA=api|static, по умолчанию api. Артефакт подменяет источник сам.
import type { CodeRequested, Format, MatchReport, MatchSummary, ProgressPoint, SetupFrame, SetupIn, User } from "./types";

export type UploadMeta = { title: string; date: string; format?: Format };
export type UploadHandle = { promise: Promise<MatchSummary>; abort: () => void };

export interface DataSource {
  mode: "api" | "static";
  getMe(): Promise<User | null>;
  requestCode(email: string): Promise<CodeRequested>;
  verify(email: string, code: string): Promise<User>;
  logout(): Promise<void>;
  updateMe(patch: { name: string }): Promise<User>;
  listMatches(): Promise<MatchSummary[]>;
  getMatch(id: string): Promise<MatchReport>;
  upload(file: File, meta: UploadMeta, onProgress: (sent: number, total: number) => void): UploadHandle;
  getSetup(id: string): Promise<SetupFrame>;
  postSetup(id: string, body: SetupIn): Promise<MatchSummary>;
  deleteMatch(id: string): Promise<void>;
  /** null, если ручки динамики нет: тогда экран считает ее сам из отчетов. */
  progress(): Promise<ProgressPoint[] | null>;
  /** Полный адрес видео, кадра или постера из отчета. */
  media(url: string): string;
}

export class ApiError extends Error {
  status: number;
  aborted: boolean;
  constructor(status: number, message: string, aborted = false) {
    super(message);
    this.status = status;
    this.aborted = aborted;
  }
}

/** Переменные окружения Next подставляет при сборке. В артефакте process нет, тогда берем запасное значение. */
export function env(name: "NEXT_PUBLIC_DATA" | "NEXT_PUBLIC_API_BASE" | "NEXT_PUBLIC_BASE_PATH"): string | undefined {
  try {
    // имена выписаны явно: Next подставляет только такие обращения
    if (name === "NEXT_PUBLIC_DATA") return process.env.NEXT_PUBLIC_DATA;
    if (name === "NEXT_PUBLIC_API_BASE") return process.env.NEXT_PUBLIC_API_BASE;
    return process.env.NEXT_PUBLIC_BASE_PATH;
  } catch {
    return undefined;
  }
}

export const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : "Что-то пошло не так. Обновите страницу");

