"use client";

import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { GoogleLogo } from "@phosphor-icons/react";
import { Court } from "@/components/court/Court";
import { Wordmark } from "@/components/site/Wordmark";
import { useStore } from "@/lib/store";
import "@/styles/app.css";

export default function Login() {
  const store = useStore();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(["", "", "", "", "", ""]);
  const cells = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (store.ready && store.signedIn) router.replace("/app/");
  }, [store.ready, store.signedIn, router]);

  function send(e: FormEvent) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setError("Проверьте почту, в адресе нужна @ и домен");
      return;
    }
    setError("");
    setBusy(true);
    window.setTimeout(() => {
      setBusy(false);
      setSent(true);
      window.setTimeout(() => cells.current[0]?.focus(), 50);
    }, 700);
  }

  function enter(next: string[]) {
    if (next.every((c) => c)) {
      store.signIn(email);
      router.push("/app/");
    }
  }

  function setCell(i: number, v: string) {
    const d = v.replace(/\D/g, "").slice(-1);
    const next = code.map((c, k) => (k === i ? d : c));
    setCode(next);
    if (d && i < 5) cells.current[i + 1]?.focus();
    enter(next);
  }

  function onKey(i: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !code[i] && i > 0) cells.current[i - 1]?.focus();
  }

  function onPaste(e: ClipboardEvent) {
    const d = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!d) return;
    e.preventDefault();
    const next = Array.from({ length: 6 }, (_, k) => d[k] ?? "");
    setCode(next);
    cells.current[Math.min(d.length, 5)]?.focus();
    enter(next);
  }

  return (
    <div className="login">
      <div className="login__bg" aria-hidden="true"><Court label="" /></div>
      <header className="login__head container"><Wordmark /></header>
      <main id="main" className="login__main">
        <div className="login__card">
          {!sent ? (
            <form onSubmit={send} noValidate className="login__form">
              <h1 className="login__title">Вход</h1>
              <p className="ink-2">Пришлем код на почту. Пароль не нужен.</p>
              <div className="field">
                <label htmlFor="email">Почта</label>
                <input id="email" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!error} aria-describedby="email-help" placeholder="you@example.com" />
                <p id="email-help" className={error ? "field__help field__help--error" : "field__help"} role={error ? "alert" : undefined}>{error}</p>
              </div>
              <button type="submit" className="btn btn--primary" aria-busy={busy} disabled={busy}>{busy ? "Отправляем" : "Получить код"}</button>
              <button type="button" className="btn btn--quiet" onClick={() => { store.signIn("google@example.com"); router.push("/app/"); }}>
                <GoogleLogo size={18} weight="bold" aria-hidden="true" /> Войти через Google
              </button>
            </form>
          ) : (
            <div className="login__form">
              <h1 className="login__title">Код из письма</h1>
              <p className="ink-2">Отправили шесть цифр на {email}.</p>
              <fieldset className="code" onPaste={onPaste}>
                <legend className="sr-only">Код из шести цифр</legend>
                {code.map((c, i) => (
                  <input key={i} ref={(el) => { cells.current[i] = el; }} className="code__cell num" inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"} maxLength={1} value={c} aria-label={`Цифра ${i + 1}`} onChange={(e) => setCell(i, e.target.value)} onKeyDown={(e) => onKey(i, e)} />
                ))}
              </fieldset>
              <p className="muted login__note">Это прототип, подойдет любой код.</p>
              <button type="button" className="link" onClick={() => { setSent(false); setCode(["", "", "", "", "", ""]); }}>Другая почта</button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
