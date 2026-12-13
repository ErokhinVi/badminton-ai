// Какой источник данных у приложения сейчас. Выбор через NEXT_PUBLIC_DATA=api|static, по умолчанию api.
import { createApiSource } from "./api";
import { createDemoSource } from "./demo";
import { env, type DataSource } from "./source";

let active: DataSource | null = null;

/** Подменить источник (артефакт встраивает демо-данные сам). */
export function setSource(s: DataSource) {
  active = s;
}

export function source(): DataSource {
  if (!active) active = env("NEXT_PUBLIC_DATA") === "static" ? createDemoSource() : createApiSource();
  return active;
}
