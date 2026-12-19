"use client"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import Script from "next/script"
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
        onError={() => fail("Не удалось открыть страницу входа Google.")}
      />
    </>
  )
}
export default function Login() {
  const [reg, register] = useState<boolean>(),
    [busy, set] = useState(false),
    [error, fail] = useState("")
  const [options, enable] = useState<Options>(),
    [code, mode] = useState(false),
    [sent, to] = useState("")
  const initializing = reg === undefined
  const codeField = useRef<HTMLInputElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const viaKey = useRef(false)
  useLayoutEffect(() => {
    // After a keyboard switch the next Tab would skip the entire new form.
    if (!viaKey.current) return
    viaKey.current = false
    form.current?.querySelector("input")?.focus()
  }, [reg, code])
  useEffect(() => {
    // Move focus only after the user requested a one-time code.
    if (sent) codeField.current?.focus()
  }, [sent])
  useLayoutEffect(() => {
    register(location.hash === "#new")
  }, [])
  useEffect(() => {
    api<boolean>("/session")
      .then((ok) => {
        if (ok) location.replace("/app/")
      })
      .catch(() => {})
    api<Options>("/auth/options")
      .then(enable)
      .catch(() => {})
  }, [])
  function label(signUp: string, signIn: string) {
    if (reg !== undefined) return reg ? signUp : signIn
    return (
      <>
        <span data-signup>{signUp}</span>
        <span data-signin>{signIn}</span>
      </>
    )
  }
  function toggle(keyboard: boolean, next: boolean, byCode = false) {
    viaKey.current = keyboard
    register(next)
    fail("")
    mode(byCode)
    to("")
    history.replaceState(null, "", next ? "/login/#new" : "/login/")
  }
  return (
    <main id="new" className="auth" data-signup={reg || undefined} suppressHydrationWarning>
      {/* Static HTML cannot see the fragment. Chromium may paint before :target matches. */}
      <script>{'if(location.hash==="#new")document.currentScript.parentElement.dataset.signup=""'}</script>
      <section>
        <Brand />
        <noscript>
          <p>Для входа и регистрации включите JavaScript и обновите страницу.</p>
        </noscript>
        <form
          ref={form}
          className="stack"
          method="post"
          data-initializing={initializing || undefined}
          onSubmit={async (e) => {
            e.preventDefault()
            if (initializing || busy) return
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
          <h1>{code ? "Вход по коду" : label("Регистрация", "Вход")}</h1>
          {reg !== false && (
            <>
              <label data-signup>
                Имя
                <input required maxLength={40} autoComplete="name" name="name" />
              </label>
            </>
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
                <small>Код из шести цифр действует 10 минут.</small>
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
                autoComplete={initializing ? "off" : reg ? "new-password" : "current-password"}
                name="password"
              />
              {reg !== false && <small data-signup>Минимум 8 символов</small>}
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={initializing || busy} className="btn gold">
            {busy ? "Проверяем…" : code && !sent ? "Получить код" : label("Создать аккаунт", "Войти")}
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
              Изменить почту или получить новый код
            </button>
          )}
          {!code && (
            <button disabled={initializing || busy} type="button" className="txt" onClick={(event) => toggle(event.detail === 0, !reg)}>
              {label("Уже есть аккаунт", "Создать аккаунт")}
            </button>
          )}
          {options?.emailCode && (
            <button type="button" disabled={busy} onClick={(event) => toggle(event.detail === 0, false, !code)}>
              {code ? "Войти с паролем" : "Войти по коду из письма"}
            </button>
          )}
          {options?.googleClientId && <Google client={options.googleClientId} fail={fail} />}
        </form>
        <Info disabled={initializing} />
      </section>
    </main>
  )
}
