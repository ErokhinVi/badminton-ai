// Маршрутизация для артефакта: страница живет во фрейме, и наружу передается только
// простой якорь (#login, #matches, #match-m-1210). Параметры вроде вкладки отчета
// держим в памяти, адрес страницы при этом не меняется.
import { useSyncExternalStore } from "react";

export type Route = { path: string; query: string };

const HASH: Record<string, string> = { "/": "", "/login/": "login", "/privacy/": "privacy", "/app/": "matches", "/app/progress/": "progress", "/app/profile/": "profile" };
const PATH: Record<string, string> = Object.fromEntries(Object.entries(HASH).map(([p, h]) => [h, p]));

const norm = (p: string) => (p.endsWith("/") ? p : `${p}/`);

export function hashOf(r: Route): string {
  if (r.path === "/app/match/") {
    const id = new URLSearchParams(r.query).get("id") ?? "";
    return `match-${id}`;
  }
  return HASH[r.path] ?? "lost";
}

function fromHash(h: string): Route {
  const name = h.replace(/^#/, "");
  if (name.startsWith("match-")) return { path: "/app/match/", query: `id=${encodeURIComponent(name.slice(6))}` };
  if (name in PATH) return { path: PATH[name], query: "" };
  return { path: "/lost/", query: "" };
}

let current: Route = fromHash(typeof location === "undefined" ? "" : location.hash);
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function setRoute(next: Route) {
  const pathChanged = next.path !== current.path || hashOf(next) !== hashOf(current);
  current = next;
  const h = hashOf(next);
  if (location.hash.replace(/^#/, "") !== h) {
    try {
      location.hash = h;
    } catch {
      // во фрейме без доступа к адресу просто живем в памяти
    }
  }
  if (pathChanged) window.scrollTo(0, 0);
  emit();
}

export function navigate(href: string) {
  const [p, q = ""] = href.split("?");
  setRoute({ path: norm(p || "/"), query: q });
}

window.addEventListener("hashchange", () => {
  const h = location.hash.replace(/^#/, "");
  if (h === hashOf(current)) return;
  current = fromHash(h);
  window.scrollTo(0, 0);
  emit();
});

export function useRoute(): Route {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );
}
