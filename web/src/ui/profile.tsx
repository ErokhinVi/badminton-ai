"use client"
import { useState, useRef } from "react"
import { Camera, LogOut, Trash, Check } from "lucide-react"
import { Breakable } from "@/components/ui/breakable"
import { Modal } from "./common"
import { Select } from "./select"
import { Info } from "./info"
import { t } from "@/data/ru"
import { useApp } from "./shell"
export function Profile() {
  const { profile, save, exit } = useApp(),
    [user, set] = useState(profile),
    [confirm, ask] = useState(false),
    [msg, notify] = useState(""),
    [busy, wait] = useState(false),
    photo = useRef<HTMLInputElement>(null)
  function change(fields: Partial<typeof user>) {
    notify("")
    set((prev) => ({ ...prev, ...fields }))
  }
  function read(file?: File) {
    if (!file) return
    const img = new Image(),
      url = URL.createObjectURL(file)
    img.onload = () => {
      const c = document.createElement("canvas")
      c.width = c.height = 160
      const n = Math.min(img.width, img.height)
      c.getContext("2d")!.drawImage(img, (img.width - n) / 2, (img.height - n) / 2, n, n, 0, 0, 160, 160)
      change({ photo: c.toDataURL("image/jpeg", 0.84) })
      URL.revokeObjectURL(url)
    }
    img.onerror = () => {
      notify(t.photoError)
      URL.revokeObjectURL(url)
    }
    img.src = url
  }
  return (
    <div className="profile stack enter">
      <h1>{t.nav[2]}</h1>
      <form
        className="panel profileForm"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy) return
          wait(true)
          const ok = await save({ ...user, name: user.name.trim() })
          wait(false)
          notify(ok ? t.saved : t.error)
        }}
      >
        <input
          hidden
          type="file"
          ref={photo}
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => read(e.target.files?.[0])}
        />
        <div className="profileId">
          <button className="inline changePhoto" type="button" onClick={() => photo.current?.click()}>
            <span
              className="avatar"
              style={{ backgroundImage: user.photo ? "url(" + user.photo + ")" : undefined }}
            >
              {!user.photo && (user.name[0] || user.email[0])}
              <i>
                <Camera size={19} />
              </i>
            </span>
            {t.photo}
          </button>
          <div>
            <h3>{user.name.trim()}</h3>
            <small><Breakable text={user.email} /></small>
          </div>
        </div>
        <div className="stack profileFields">
          <label>
            {t.person}
            <input
              required
              maxLength={40}
              value={user.name}
              onChange={(e) => change({ name: e.target.value })}
            />
          </label>
          <div className="cols">
            <div className="stack">
              {t.hand}
              <Select labels={t.hands} value={user.hand} onChange={(hand) => change({ hand })} />
            </div>
            <div className="stack">
              {t.usual}
              <Select labels={t.formats} value={+user.solo} onChange={(v) => change({ solo: !!v })} />
            </div>
          </div>
          <label>
            {t.partners}
            <input value={user.partners} onChange={(e) => change({ partners: e.target.value })} />
          </label>
          <label>
            {t.level}
            <select value={user.level} onChange={(e) => change({ level: +e.target.value })}>
              {t.levels.map((s, i) => (
                <option value={i} key={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            <input
              type="checkbox"
              role="switch"
              checked={user.consent}
              onChange={(e) => change({ consent: e.target.checked })}
            />
            {t.consent}
          </label>
          <div className="row profileSave">
            <button className="btn gold" disabled={busy || !user.name.trim()}>
              {busy ? "Сохраняем…" : t.save}
            </button>
            <span role="status">
              {msg === t.saved && <Check size={18} />} {msg}
            </span>
          </div>
        </div>
      </form>
      <div className="row spread">
        <button className="inline" onClick={() => exit(false)}>
          <LogOut size={19} />
          {t.logout}
        </button>
        <button className="inline danger" onClick={() => ask(true)}>
          <Trash size={18} />
          {t.remove}
        </button>
      </div>
      <Info credits />
      {confirm && (
        <Modal close={() => ask(false)}>
          <h3 id="modal-heading">{t.sure}</h3>
          <button className="btn" onClick={() => ask(false)}>
            {t.cancel}
          </button>
          <button className="danger" onClick={() => exit(true)}>
            {t.remove}
          </button>
        </Modal>
      )}
    </div>
  )
}
