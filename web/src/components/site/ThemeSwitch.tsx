"use client";

import { useEffect, useState } from "react";
import { THEMES, applyTheme, currentTheme, variantsEnabled, type ThemeId } from "@/lib/theme";

/** Переключатель вариантов дизайна. Виден только при ?variants в адресе (и дальше запоминается) или в артефакте. */
export function ThemeSwitch() {
  const [show, setShow] = useState(false);
  const [theme, setTheme] = useState<ThemeId>("emerald");
  useEffect(() => {
    setShow(variantsEnabled());
    setTheme(currentTheme());
  }, []);
  if (!show) return null;
  return (
    <div className="themeswitch" role="group" aria-label="Вариант дизайна">
      <span className="themeswitch__label">Вариант</span>
      {THEMES.map((t) => (
        <button
          key={t.id}
          type="button"
          className="themeswitch__btn"
          aria-pressed={theme === t.id}
          title={t.note}
          onClick={() => {
            applyTheme(t.id);
            setTheme(t.id);
          }}
        >
          {t.name}
        </button>
      ))}
    </div>
  );
}
