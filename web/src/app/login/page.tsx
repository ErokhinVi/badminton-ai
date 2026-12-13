"use client";

import { Suspense, useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Court } from "@/components/court/Court";
import { Wordmark } from "@/components/site/Wordmark";
import { source } from "@/lib/backend";
import { messageOf } from "@/lib/source";
import { useSession } from "@/lib/store";
import "@/styles/app.css";

const EMPTY = ["", "", "", "", "", ""];

/** Куда вернуться после входа: только свои адреса внутри приложения. */
function safeNext(raw: string | null) {
  return raw && raw.startsWith("/app/") && !raw.startsWith("//") ? raw : "/app/";
}

function LoginForm() {
  const session = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [devCode, setDevCode] = useState("");
  const [code, setCodeState] = useState(EMPTY);
  // последнее значение держим и в ref: быстрый ввод приходит раньше, чем React перерисует ячейки
  const codeRef = useRef(EMPTY);
  const setCode = (next: string[]) => {
    codeRef.current = next;
    setCodeState(next);
  };
  const cells = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => session.ensure(), [session]);
  useEffect(() => {
    if (session.user) router.replace(next);
  }, [session.user, router, next]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError("Проверьте почту: нужен адрес с @ и доменом");
      return;
    }
    setError("");
    setBusy(true);
    try {
      const r = await source().requestCode(email.trim());
      setDevCode(r?.dev_code ?? "");
      setSent(true);
      setCode(EMPTY);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(next6: string[]) {
    if (!next6.every((c) => c)) return;
    setBusy(true);
    setError("");
    try {
      const u = await source().verify(email.trim(), next6.join(""));
      session.setUser(u);
      router.replace(next);
    } catch (err) {
      setError(messageOf(err));
      setCode(EMPTY);
      window.setTimeout(() => cells.current[0]?.focus(), 30);
    } finally {
      setBusy(false);
    }
  }

  function setCell(i: number, v: string) {
    const digits = v.replace(/\D/g, "");
    if (digits.length > 2) {
      // автозаполнение кода из письма кладет все цифры в одно поле
      const all = Array.from({ length: 6 }, (_, k) => digits[k] ?? "");
      setCode(all);
      cells.current[Math.min(digits.length, 5)]?.focus();
      void verify(all);
      return;
    }
    const d = digits.slice(-1); // в заполненную ячейку дописали цифру: берем новую
    const nextCode = codeRef.current.map((c, k) => (k === i ? d : c));
    setCode(nextCode);
    if (d && i < 5) cells.current[i + 1]?.focus();
    void verify(nextCode);
  }

  function onKey(i: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !codeRef.current[i] && i > 0) cells.current[i - 1]?.focus();
  }

  function onPaste(e: ClipboardEvent) {
    const d = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!d) return;
    e.preventDefault();
    const all = Array.from({ length: 6 }, (_, k) => d[k] ?? "");
    setCode(all);
    cells.current[Math.min(d.length, 5)]?.focus();
    void verify(all);
  }

  if (session.mode === "static") {
    return (
      <div className="login__form">
        <h1 className="login__title">Вход</h1>
        <p className="ink-2">Это демо без сервера: входа и загрузки здесь нет. Зато можно открыть готовые разборы.</p>
        <Link href="/app/" className="btn btn--primary">Смотреть примеры</Link>
      </div>
    );
  }

  return !sent ? (
    <form onSubmit={send} noValidate className="login__form">
      <h1 className="login__title">Вход</h1>
      <p className="ink-2">Пришлем код на почту. Пароль не нужен.</p>
      <div className="field">
        <label htmlFor="email">Почта</label>
        <input id="email" type="email" autoComplete="email" inputMode="email" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!error} aria-describedby="email-help" placeholder="you@example.com" />
        <p id="email-help" className={error ? "field__help field__help--error" : "field__help"} role={error ? "alert" : undefined}>{error}</p>
      </div>
      <button type="submit" className="btn btn--primary" aria-busy={busy}>{busy ? "Отправляем" : "Получить код"}</button>
      <Link href="/app/" className="link login__alt">Сначала посмотреть примеры</Link>
    </form>
  ) : (
    <div className="login__form">
      <h1 className="login__title">Код из письма</h1>
      <p className="ink-2">Отправили шесть цифр на {email.trim()}.</p>
      {devCode && (
        <p className="login__dev" role="note">
          Режим разработки: письмо не уходит, код <button type="button" className="link num" onClick={() => { const all = devCode.split("").slice(0, 6); setCode(all); void verify(all); }}>{devCode}</button>
        </p>
      )}
      <fieldset className="code" onPaste={onPaste} disabled={busy}>
        <legend className="sr-only">Код из шести цифр</legend>
        {code.map((c, i) => (
          <input key={i} ref={(el) => { cells.current[i] = el; }} className="code__cell num" inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"} autoFocus={i === 0} value={c} aria-label={`Цифра ${i + 1}`} onChange={(e) => setCell(i, e.target.value)} onKeyDown={(e) => onKey(i, e)} />
        ))}
      </fieldset>
      <p className={error ? "field__help field__help--error" : "field__help"} role={error ? "alert" : undefined} aria-live="polite">{busy ? "Проверяем" : error}</p>
      <div className="login__links">
        <button type="button" className="link" onClick={() => { setSent(false); setError(""); }}>Другая почта</button>
        <button type="button" className="link" onClick={(e) => send(e as unknown as FormEvent)}>Прислать код еще раз</button>
      </div>
    </div>
  );
}

export default function Login() {
  return (
    <div className="login">
      <div className="login__bg" aria-hidden="true"><Court label="" /></div>
      <header className="login__head container"><Wordmark /></header>
      <main id="main" className="login__main">
        <div className="login__card">
          <Suspense fallback={<div className="skeleton" style={{ blockSize: 240 }} />}>
            <LoginForm />
          </Suspense>
        </div>
      </main>
    </div>
  );
}
