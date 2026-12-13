/** Варианты дизайна для сравнения. Основной («emerald») — без атрибута data-theme. */
export const THEMES = [
  { id: "emerald", name: "Изумруд", note: "основной: темный изумруд и золото" },
  { id: "kort", name: "Корт", note: "светлый, дневной" },
  { id: "tablo", name: "Табло", note: "графит и цифры как на табло" },
  { id: "klub", name: "Клуб", note: "классика старого клуба" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];

const KEY = "bai-theme";
const SHOW_KEY = "bai-variants";

function valid(id: string | null | undefined): id is ThemeId {
  return !!id && THEMES.some((t) => t.id === id);
}

export function applyTheme(id: ThemeId): void {
  const root = document.documentElement;
  if (id === "emerald") delete root.dataset.theme;
  else root.dataset.theme = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {}
}

export function currentTheme(): ThemeId {
  const d = document.documentElement.dataset.theme;
  return valid(d) ? d : "emerald";
}

/** Показывать ли переключатель: ?variants или ?theme в адресе, флаг в localStorage или сборка-артефакт. */
export function variantsEnabled(): boolean {
  if ((window as unknown as { __BAI_VARIANTS__?: boolean }).__BAI_VARIANTS__) return true;
  const q = new URLSearchParams(window.location.search);
  try {
    if (q.has("variants") || q.has("theme")) localStorage.setItem(SHOW_KEY, "1");
    return localStorage.getItem(SHOW_KEY) === "1";
  } catch {
    return q.has("variants") || q.has("theme");
  }
}

/** Ранний скрипт для <head>: ставит тему до первой отрисовки, без вспышки. */
export const THEME_BOOT = `(function(){try{var q=new URLSearchParams(location.search).get("theme");var ok=${JSON.stringify(
  THEMES.map((t) => t.id),
)};var t=ok.indexOf(q)>=0?q:localStorage.getItem("${KEY}");if(q&&ok.indexOf(q)>=0)localStorage.setItem("${KEY}",q);if(t&&t!=="emerald"&&ok.indexOf(t)>=0)document.documentElement.dataset.theme=t;}catch(e){}})();`;
