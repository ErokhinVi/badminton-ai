"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChartLineUp, ListBullets, UploadSimple, UserCircle } from "@phosphor-icons/react";
import { Wordmark } from "@/components/site/Wordmark";
import { useStore } from "@/lib/store";
import { UploadDialog } from "./UploadDialog";

type ShellCtx = { openUpload: (file?: File) => void; toast: (text: string) => void };
const Ctx = createContext<ShellCtx | null>(null);
export const useShell = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("Shell missing");
  return c;
};

const NAV = [
  { href: "/app/", label: "Матчи", icon: ListBullets, match: (p: string) => p === "/app" || p === "/app/" || p.startsWith("/app/match") },
  { href: "/app/progress/", label: "Прогресс", icon: ChartLineUp, match: (p: string) => p.startsWith("/app/progress") },
  { href: "/app/profile/", label: "Профиль", icon: UserCircle, match: (p: string) => p.startsWith("/app/profile"), mobileOnly: true },
];

export function Shell({ children }: { children: ReactNode }) {
  const store = useStore();
  const router = useRouter();
  const path = usePathname();
  const [upload, setUpload] = useState<{ open: boolean; file?: File }>({ open: false });
  const [toastText, setToastText] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const toastTimer = useRef<number>(0);
  const dragDepth = useRef(0);

  useEffect(() => {
    if (store.ready && !store.signedIn) router.replace("/login/");
  }, [store.ready, store.signedIn, router]);

  const toast = useCallback((text: string) => {
    setToastText(text);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastText(null), 3200);
  }, []);
  const openUpload = useCallback((file?: File) => setUpload({ open: true, file }), []);

  // файл можно бросить в любое место приложения
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; dragDepth.current++; setDrag(true); };
    const leave = () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDrag(false); };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDrag(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) openUpload(f);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [openUpload]);

  if (!store.ready || !store.signedIn) return <div className="app-wait" aria-busy="true" />;

  const initial = (store.profile.name || "Я").slice(0, 1).toUpperCase();
  return (
    <Ctx.Provider value={{ openUpload, toast }}>
      <header className="topbar">
        <div className="topbar__pill">
          <Wordmark href="/app/" />
          <nav className="topbar__nav" aria-label="Разделы">
            {NAV.filter((n) => !n.mobileOnly).map((n) => (
              <Link key={n.href} href={n.href} className="topbar__link" aria-current={n.match(path) ? "page" : undefined}>{n.label}</Link>
            ))}
          </nav>
          <div className="topbar__end">
            <button type="button" className="btn btn--primary btn--sm topbar__upload" onClick={() => openUpload()}>
              <UploadSimple size={18} weight="bold" aria-hidden="true" /> Загрузить матч
            </button>
            <Link href="/app/profile/" className="avatar" aria-label="Профиль" aria-current={path.startsWith("/app/profile") ? "page" : undefined}>{initial}</Link>
          </div>
        </div>
      </header>

      <main id="main" className="app-main">{children}</main>

      <nav className="tabbar" aria-label="Разделы">
        {NAV.map((n) => (
          <Link key={n.href} href={n.href} className="tabbar__link" aria-current={n.match(path) ? "page" : undefined}>
            <n.icon size={24} weight={n.match(path) ? "fill" : "regular"} aria-hidden="true" />
            {n.label}
          </Link>
        ))}
      </nav>
      <button type="button" className="fab" onClick={() => openUpload()} aria-label="Загрузить матч">
        <UploadSimple size={26} weight="bold" aria-hidden="true" />
      </button>

      {drag && (
        <div className="dropzone-overlay" aria-hidden="true">
          <p>Отпустите, чтобы загрузить матч</p>
        </div>
      )}
      <UploadDialog open={upload.open} file={upload.file} onClose={() => setUpload({ open: false })} onDone={(title) => { setUpload({ open: false }); toast(`«${title}» в обработке`); router.push("/app/"); }} />
      {toastText && <div className="toast" role="status">{toastText}</div>}
    </Ctx.Provider>
  );
}
