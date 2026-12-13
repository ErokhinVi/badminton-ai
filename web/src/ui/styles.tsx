"use client"
import { useEffect, useState } from "react"
import { Palette } from "@phosphor-icons/react/ssr"
export function StylePicker() {
  const [name, set] = useState("club")
  useEffect(() => set(document.documentElement.dataset.design || "club"), [])
  return (
    <label className="theme" title="Оформление">
      <Palette size={20} />
      <select
        aria-label="Оформление"
        value={name}
        onChange={(e) => {
          const v = e.target.value
          document.documentElement.dataset.design = v
          set(v)
          try {
            localStorage.setItem("court-style", v)
          } catch {}
          try {
            const u = new URL(location.href)
            if (u.searchParams.has("design")) {
              u.searchParams.set("design", v)
              history.replaceState(history.state, "", u)
            }
          } catch {}
        }}
      >
        <option value="club">Клуб</option>
        <option value="paper">Дневник</option>
        <option value="line">Табло</option>
      </select>
    </label>
  )
}
