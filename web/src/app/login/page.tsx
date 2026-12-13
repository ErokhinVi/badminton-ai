"use client"
import { useEffect, useRef, useState } from "react"
import Script from "next/script"
import { TextEffect } from "@/components/ui/text-effect"
import { Brand } from "@/ui/common"
import { Info } from "@/ui/info"
import { api } from "@/data/api"
import { changed } from "@/data/tabs"
import { LogIn } from "lucide-react"

type Options = { emailCode: boolean; googleClientId: string | null }
type Identity = {
  initialize: (config: { client_id: string; callback: (res: { credential: string }) => void }) => void
  renderButton: (parent: HTMLElement, config: Record<string, string>) => void
}
function Google({ client, fail }: { client: string; fail: (s: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  function ready() {
    const identity = (window as Window & { google?: { accounts: { id: Identity } } }).google?.accounts.id
    if (!identity || !ref.current) return
    identity.initialize({
      client_id: client,
      callback: async ({ credential }) => {
        try {
          await api("/auth/google", "POST", { credential })
          changed("session")
          location.replace("/app/")
        } catch (e) {
          fail((e as Error).message)
        }
      },
    })
    identity.renderButton(ref.current, {
      theme: "outline",
      size: "large",
      locale: "ru",
      text: "continue_with",
    })
  }
  return (
    <>
      <div ref={ref} />
      <Script
        src="https://accounts.google.com/gsi/client"
        onReady={ready}
        onError={() => fail("Не удалось открыть вход через Google.")}
      />
    </>
  )
}
export default function Login() {
  const [reg, register] = useState(false),
    [busy, set] = useState(false),
    [error, fail] = useState("")
  const [options, enable] = useState<Options>(),
    [code, mode] = useState(false),
    [sent, to] = useState("")
  const codeField = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // Move focus only after the user requested a one-time code.
    if (sent) codeField.current?.focus()
  }, [sent])
  useEffect(() => {
    register(location.hash === "#new")
    api<boolean>("/session")
      .then((ok) => {
        if (ok) location.replace("/app/")
      })
      .catch(() => {})
    api<Options>("/auth/options")
      .then(enable)
      .catch(() => {})
  }, [])
  function toggle(next: boolean, byCode = false) {
    register(next)
    fail("")
    mode(byCode)
    to("")
    history.replaceState(null, "", next ? "/login/#new" : "/login/")
  }
  return (
    <main className="auth">
      <section>
        <Brand />
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            set(true)
            fail("")
            const fields = Object.fromEntries(new FormData(e.currentTarget))
            try {
              if (code && !sent) {
                await api("/auth/code", "POST", fields)
                to(String(fields.email))
                set(false)
                return
              }
              await api(code ? "/auth/verify" : reg ? "/register" : "/login", "POST", fields)
              changed("session")
              location.replace("/app/")
            } catch (e) {
              fail((e as Error).message)
              set(false)
            }
          }}
        >
          <TextEffect as="h1" preset="slide">
            {code ? "Вход по коду" : reg ? "Регистрация" : "Вход"}
          </TextEffect>
          {reg && (
            <label>
              Имя
              <input required maxLength={40} autoComplete="name" name="name" />
            </label>
          )}
          <label>
            Почта
            <input required readOnly={!!sent} type="email" autoComplete="email" name="email" />
          </label>
          {code ? (
            sent && (
              <label>
                Код из письма
                <input
                  ref={codeField}
                  type="text"
                  name="code"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                />
                <small>Введите шесть цифр. Код действует 10 минут.</small>
              </label>
            )
          ) : (
            <label>
              Пароль
              <input
                required
                minLength={8}
                maxLength={256}
                type="password"
                autoComplete={reg ? "new-password" : "current-password"}
                name="password"
              />
              {reg && <small>Минимум 8 символов</small>}
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <button disabled={busy} className="btn gold">
            {busy ? "Проверяем…" : code && !sent ? "Получить код" : reg ? "Создать аккаунт" : "Войти"}
            <LogIn size="1em" />
          </button>
          {sent && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                to("")
                fail("")
              }}
            >
              Изменить почту или запросить код еще раз
            </button>
          )}
          {!code && (
            <button disabled={busy} type="button" className="txt" onClick={() => toggle(!reg)}>
              {reg ? "Уже есть аккаунт" : "Создать аккаунт"}
            </button>
          )}
          {options?.emailCode && (
            <button type="button" disabled={busy} onClick={() => toggle(false, !code)}>
              {code ? "Войти с паролем" : "Войти по коду из письма"}
            </button>
          )}
          {options?.googleClientId && <Google client={options.googleClientId} fail={fail} />}
        </form>
        <Info />
      </section>
    </main>
  )
}
