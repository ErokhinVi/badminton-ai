"use client";

// Загрузка видео живет выше окна: окно можно закрыть, а файл продолжит уходить на сервер.
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { source } from "@/lib/backend";
import { ApiError, messageOf, type UploadMeta } from "@/lib/source";
import type { MatchSummary } from "@/lib/types";

export type UploadState =
  | { phase: "idle" }
  | { phase: "uploading"; name: string; title: string; sent: number; total: number }
  | { phase: "finishing"; name: string; title: string } // файл ушел, сервер готовит видео
  | { phase: "done"; name: string; title: string; match: MatchSummary }
  | { phase: "error"; name: string; title: string; message: string }
  | { phase: "cancelled" };

type Ctx = {
  state: UploadState;
  start: (file: File, meta: UploadMeta) => void;
  cancel: () => void;
  reset: () => void;
};

const UploadCtx = createContext<Ctx | null>(null);

export function UploadProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<UploadState>({ phase: "idle" });
  const abortRef = useRef<(() => void) | null>(null);

  const start = useCallback((file: File, meta: UploadMeta) => {
    const name = file.name;
    const title = meta.title;
    setState({ phase: "uploading", name, title, sent: 0, total: file.size });
    try {
      const h = source().upload(file, meta, (sent, total) => {
        setState(sent >= total ? { phase: "finishing", name, title } : { phase: "uploading", name, title, sent, total });
      });
      abortRef.current = h.abort;
      h.promise
        .then((match) => setState({ phase: "done", name, title, match }))
        .catch((e) => {
          if (e instanceof ApiError && e.aborted) setState({ phase: "cancelled" });
          else setState({ phase: "error", name, title, message: messageOf(e) });
        })
        .finally(() => {
          abortRef.current = null;
        });
    } catch (e) {
      setState({ phase: "error", name, title, message: messageOf(e) });
    }
  }, []);

  const cancel = useCallback(() => abortRef.current?.(), []);
  const reset = useCallback(() => setState({ phase: "idle" }), []);

  return <UploadCtx.Provider value={{ state, start, cancel, reset }}>{children}</UploadCtx.Provider>;
}

export function useUploads() {
  const c = useContext(UploadCtx);
  if (!c) throw new Error("UploadProvider missing");
  return c;
}
