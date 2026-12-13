"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChartLineUp, ListBullets, UploadSimple, UserCircle } from "@phosphor-icons/react";
import { Wordmark } from "@/components/site/Wordmark";
import { useSession } from "@/lib/store";
import { UploadDialog } from "./UploadDialog";
import { UploadProvider, useUploads } from "./uploads";

type Toast = { text: string; action?: { label: string; run: () => void } };
type ShellCtx = {
  /** Открыть окно загрузки: с файлом (перетащили на окно) или на шаге «Кто есть кто» для готового к настройке матча. */
  openUpload: (opts?: { file?: File; setupId?: string }) => void;
  toast: (text: string, action?: Toast["action"]) => void;
  /** Растет, когда список матчей нужно перечитать (загрузили, начали разбор, удалили). */
  version: number;
  bump: () => void;
};
const Ctx = createContext<ShellCtx | null>(null);
export const useShell = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("Shell missing");
  return c;
};

const NAV = [
  { href: "/app/", label: "Матчи", icon: ListBullets, match: (p: string) => p === "/app" || p === "/app/" || p.startsWith("/app/match") },
  { href: "/app/progress/", label: "Прогресс", icon: ChartLineUp, match: (p: string) => p.startsWith("/app/progress") },
  { href: "/app/profile/", label: "Профиль", icon: UserCircle, match: (p: string) => p.startsWith("/app/profile"), account: true },
];

export function Shell({ children }: { children: ReactNode }) {
  return (
    <UploadProvider>
      <ShellInner>{children}</ShellInner>
    </UploadProvider>
  );
}

function ShellInner({ children }: { children: ReactNode }) {
  const session = useSession();
  const uploads = useUploads();
  const path = usePathname();
  const [dialog, setDialog] = useState<{ open: boolean; file?: File; setupId?: string }>({ open: false });
  const [toastState, setToast] = useState<Toast | null>(null);
  const [drag, setDrag] = useState(false);
  const [version, setVersion] = useState(0);
  const toastTimer = useRef(0);
  const dragDepth = useRef(0);

  useEffect(() => session.ensure(), [session]);

  const toast = useCallback((text: string, action?: Toast["action"]) => {
    setToast({ text, action });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), action ? 8000 : 3600);
  }, []);
  const openUpload = useCallback((opts: { file?: File; setupId?: string } = {}) => setDialog({ open: true, ...opts }), []);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  // загрузка закончилась, а окно уже закрыли: предлагаем отметить себя
  useEffect(() => {
    if (uploads.state.phase === "done" && !dialog.open) {
      const id = uploads.state.match.id;
      bump();
      toast("Видео загрузили. Отметьте себя на кадре", { label: "Отметить", run: () => openUpload({ setupId: id }) });
      uploads.reset();
    }
  }, [uploads, dialog.open, bump, toast, openUpload]);

  // файл можно бросить в любое место приложения
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current++;
      setDrag(true);
    };
    const leave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDrag(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDrag(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) openUpload({ file: f });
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

  const user = session.user;
  const isApi = session.mode === "api";
  const guest = isApi && session.status === "ready" && !user;
  const nav = NAV.filter((n) => !n.account || (isApi && user));
  const next = encodeURIComponent(path);
  const up = uploads.state;

  return (
    <Ctx.Provider value={{ openUpload, toast, version, bump }}>
      <header className="topbar">
        <div className="topbar__pill">
          <Wordmark href="/app/" />
          <nav className="topbar__nav" aria-label="Разделы">
            {nav.filter((n) => !n.account).map((n) => (
              <Link key={n.href} href={n.href} className="topbar__link" aria-current={n.match(path) ? "page" : undefined}>{n.label}</Link>
            ))}
          </nav>
          <div className="topbar__end">
            {!isApi && <span className="topbar__mode">Демо</span>}
            {guest ? (
              <Link href={`/login/?next=${next}`} className="btn btn--primary btn--sm">Войти</Link>
            ) : (
              <button type="button" className="btn btn--primary btn--sm topbar__upload" onClick={() => openUpload()}>
                <UploadSimple size={18} weight="bold" aria-hidden="true" /> Загрузить матч
              </button>
            )}
            {isApi && user && (
              <Link href="/app/profile/" className="avatar" aria-label={`Профиль: ${user.name || user.email}`} aria-current={path.startsWith("/app/profile") ? "page" : undefined}>
                {(user.name || user.email || "Я").slice(0, 1).toUpperCase()}
              </Link>
            )}
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="app-main">{children}</main>

      <nav className="tabbar" aria-label="Разделы" data-count={nav.length}>
        {nav.map((n) => (
          <Link key={n.href} href={n.href} className="tabbar__link" aria-current={n.match(path) ? "page" : undefined}>
            <n.icon size={24} weight={n.match(path) ? "fill" : "regular"} aria-hidden="true" />
            {n.label}
          </Link>
        ))}
      </nav>
      {!guest && (
        <button type="button" className="fab" onClick={() => openUpload()} aria-label="Загрузить матч">
          <UploadSimple size={26} weight="bold" aria-hidden="true" />
        </button>
      )}

      {(up.phase === "uploading" || up.phase === "finishing") && !dialog.open && (
        <button type="button" className="upload-pill num" onClick={() => openUpload()}>
          Загружаем {up.phase === "finishing" ? "100" : Math.floor((up.sent / Math.max(1, up.total)) * 100)}%
        </button>
      )}

      {drag && (
        <div className="dropzone-overlay" aria-hidden="true">
          <p>Отпустите, чтобы загрузить матч</p>
        </div>
      )}
      <UploadDialog
        open={dialog.open}
        file={dialog.file}
        setupId={dialog.setupId}
        onClose={() => setDialog({ open: false })}
        onStarted={(title) => {
          setDialog({ open: false });
          bump();
          toast(`«${title}»: разбор начался, ход виден в списке`);
        }}
        onChanged={bump}
      />
      {toastState && (
        <div className="toast" role="status">
          <span>{toastState.text}</span>
          {toastState.action && (
            <button type="button" className="toast__action" onClick={() => { toastState.action!.run(); setToast(null); }}>{toastState.action.label}</button>
          )}
        </div>
      )}
    </Ctx.Provider>
  );
}
