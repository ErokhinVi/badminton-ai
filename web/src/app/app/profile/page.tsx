"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useShell } from "@/components/app/Shell";
import { source } from "@/lib/backend";
import { messageOf } from "@/lib/source";
import { useSession } from "@/lib/store";

export default function ProfilePage() {
  const session = useSession();
  const router = useRouter();
  const { toast } = useShell();
  const user = session.user;
  const [name, setName] = useState(user?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setName(user?.name ?? ""), [user]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      session.setUser(await source().updateMe({ name: name.trim() }));
      toast("Имя сохранили");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    try {
      await session.signOut();
      router.push("/");
    } catch (err) {
      toast(messageOf(err));
    }
  }

  if (session.mode === "static")
    return (
      <div className="container page profile">
        <h1 className="page__title">Профиль</h1>
        <p className="ink-2">В демо профиля нет: здесь только примеры разборов.</p>
        <div><Link href="/app/" className="btn btn--primary">К примерам</Link></div>
      </div>
    );

  if (session.status !== "ready")
    return (
      <div className="container page profile" aria-busy="true">
        <div className="skeleton" style={{ blockSize: 56, inlineSize: 240 }} />
        <div className="skeleton" style={{ blockSize: 200 }} />
      </div>
    );

  if (!user)
    return (
      <div className="container page profile">
        <h1 className="page__title">Профиль</h1>
        <p className="ink-2">Войдите, чтобы увидеть свой профиль.</p>
        <div><Link href="/login/?next=%2Fapp%2Fprofile%2F" className="btn btn--primary">Войти</Link></div>
      </div>
    );

  return (
    <div className="container page profile">
      <div>
        <h1 className="page__title">Профиль</h1>
        <p className="muted">{user.email}</p>
      </div>
      <form className="profile__form panel" onSubmit={save}>
        <div className="field">
          <label htmlFor="pf-name">Имя</label>
          <input id="pf-name" type="text" autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} aria-describedby="pf-name-help" />
          <p id="pf-name-help" className={error ? "field__help field__help--error" : "field__help"} role={error ? "alert" : undefined}>{error}</p>
        </div>
        <div><button type="submit" className="btn btn--primary" aria-busy={busy}>{busy ? "Сохраняем" : "Сохранить"}</button></div>
      </form>
      <div className="profile__end">
        <button type="button" className="btn btn--quiet" onClick={signOut}>Выйти</button>
      </div>
    </div>
  );
}
