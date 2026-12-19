export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}
const fallback = "Нет связи с сервером. Проверьте подключение и попробуйте еще раз."
export async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch("/api" + url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    })
  } catch {
    throw new Error(fallback)
  }
  const data = await res.json().catch(() => null)
  if (!res.ok)
    throw new ApiError(
      typeof data?.detail === "string" ? data.detail : "Не удалось выполнить запрос",
      res.status,
    )
  if (data === null && method === "GET") throw new Error(fallback)
  return data
}
