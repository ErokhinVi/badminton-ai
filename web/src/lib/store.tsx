"use client";

// Сессия приложения: кто вошел и какой источник данных. Пользователя спрашиваем у сервера
// только на экранах приложения (ensure), лендинг сервер не трогает.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { source } from "./backend";
import { messageOf } from "./source";
import type { User } from "./types";

type Status = "idle" | "loading" | "ready" | "error";

type Session = {
  status: Status;
  user: User | null;
  error: string;
  mode: "api" | "static";
  ensure: () => void;
  reload: () => void;
  setUser: (u: User | null) => void;
  signOut: () => Promise<void>;
  seenGuide: boolean;
  markGuideSeen: () => void;
};

const Ctx = createContext<Session | null>(null);
const GUIDE_KEY = "bai-guide-seen";

export function StoreProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("idle");
  const [user, setUserState] = useState<User | null>(null);
  const [error, setError] = useState("");
  const [seenGuide, setSeenGuide] = useState(true);
  const started = useRef(false);

  useEffect(() => {
    try {
      setSeenGuide(localStorage.getItem(GUIDE_KEY) === "1");
    } catch {
      setSeenGuide(false);
    }
  }, []);

  const load = useCallback(() => {
    started.current = true;
    setStatus("loading");
    source()
      .getMe()
      .then((u) => {
        setUserState(u);
        setError("");
        setStatus("ready");
      })
      .catch((e) => {
        setError(messageOf(e));
        setStatus("error");
      });
  }, []);

  const ensure = useCallback(() => {
    if (!started.current) load();
  }, [load]);

  const value: Session = {
    status,
    user,
    error,
    mode: source().mode,
    ensure,
    reload: load,
    setUser: (u) => {
      started.current = true;
      setUserState(u);
      setStatus("ready");
    },
    signOut: async () => {
      await source().logout();
      setUserState(null);
      setStatus("ready");
    },
    seenGuide,
    markGuideSeen: () => {
      setSeenGuide(true);
      try {
        localStorage.setItem(GUIDE_KEY, "1");
      } catch {
        // без хранилища инструкция просто покажется еще раз
      }
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error("StoreProvider missing");
  return c;
}
