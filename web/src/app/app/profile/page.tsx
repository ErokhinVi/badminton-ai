"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useShell } from "@/components/app/Shell";
import { useStore, type Profile } from "@/lib/store";

export default function ProfilePage() {
  const store = useStore();
  const router = useRouter();
  const { toast } = useShell();
  const [p, setP] = useState<Profile>(store.profile);
  useEffect(() => setP(store.profile), [store.profile]);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP((x) => ({ ...x, [k]: v }));

  function save(e: FormEvent) {
    e.preventDefault();
    store.saveProfile(p);
    toast("Профиль сохранен");
  }

  return (
    <div className="container page profile">
      <h1 className="page__title">Профиль</h1>
      <p className="muted">{store.email}</p>
      <form className="profile__form panel" onSubmit={save}>
        <div className="field">
          <label htmlFor="pf-name">Имя</label>
          <input id="pf-name" type="text" autoComplete="given-name" value={p.name} onChange={(e) => set("name", e.target.value)} />
        </div>
        <fieldset className="field">
          <legend>Рабочая рука</legend>
          <div className="seg" role="group" aria-label="Рабочая рука">
            <button type="button" aria-pressed={p.hand === "right"} onClick={() => set("hand", "right")}>Правша</button>
            <button type="button" aria-pressed={p.hand === "left"} onClick={() => set("hand", "left")}>Левша</button>
          </div>
        </fieldset>
        <fieldset className="field">
          <legend>Обычно играю</legend>
          <div className="seg" role="group" aria-label="Обычный формат">
            <button type="button" aria-pressed={p.format === "doubles"} onClick={() => set("format", "doubles")}>Пары</button>
            <button type="button" aria-pressed={p.format === "singles"} onClick={() => set("format", "singles")}>Одиночка</button>
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor="pf-partners">Постоянные партнеры</label>
          <input id="pf-partners" type="text" value={p.partners} onChange={(e) => set("partners", e.target.value)} aria-describedby="pf-partners-help" />
          <p id="pf-partners-help" className="field__help">Через запятую. Так проще узнавать людей на видео.</p>
        </div>
        <div className="field">
          <label htmlFor="pf-level">Уровень</label>
          <input id="pf-level" type="text" value={p.level} onChange={(e) => set("level", e.target.value)} />
        </div>
        <label className="switch">
          <input type="checkbox" checked={p.allowTraining} onChange={(e) => set("allowTraining", e.target.checked)} />
          <span className="switch__track" aria-hidden="true" />
          Разрешить использовать мои видео для обучения модели
        </label>
        <div><button type="submit" className="btn btn--primary">Сохранить</button></div>
      </form>
      <div className="profile__end">
        <button type="button" className="btn btn--quiet" onClick={() => { store.signOut(); router.push("/"); }}>Выйти</button>
        <button type="button" className="link" onClick={() => { store.resetDemo(); router.push("/"); }}>Сбросить демо</button>
      </div>
      <p className="muted profile__note">В прототипе все хранится только в этом браузере.</p>
    </div>
  );
}
