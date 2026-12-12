"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { makeProcessingMatch, sampleMatches, type Format, type Match } from "./data";

export type Profile = {
  name: string;
  hand: "right" | "left";
  format: Format;
  partners: string;
  level: string;
  allowTraining: boolean;
};

type Uploaded = { id: string; title: string; date: string; format: Format; startedAt: number };

type State = {
  ready: boolean;
  signedIn: boolean;
  email: string;
  profile: Profile;
  seenGuide: boolean;
  uploaded: Uploaded[];
};

const KEY = "bai-proto-v1";
const PROCESS_MS = 20000;

const initial: State = {
  ready: false,
  signedIn: false,
  email: "",
  profile: { name: "Максим", hand: "right", format: "doubles", partners: "Денис", level: "Играю 3 года, любитель", allowTraining: false },
  seenGuide: false,
  uploaded: [],
};

type Ctx = State & {
  matches: Match[];
  signIn: (email: string) => void;
  signOut: () => void;
  saveProfile: (p: Profile) => void;
  markGuideSeen: () => void;
  addUpload: (u: Omit<Uploaded, "startedAt">) => void;
  progressOf: (id: string) => number;
  resetDemo: () => void;
};

const StoreCtx = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState<State>(initial);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      setS(raw ? { ...initial, ...JSON.parse(raw), ready: true } : { ...initial, ready: true });
    } catch {
      setS({ ...initial, ready: true });
    }
  }, []);

  useEffect(() => {
    if (!s.ready) return;
    const { ready: _r, ...rest } = s;
    void _r;
    try {
      localStorage.setItem(KEY, JSON.stringify(rest));
    } catch {
      // хранилище может быть недоступно (приватный режим, встроенный фрейм): прототип работает и без него
    }
  }, [s]);

  // тикаем только пока что-то обрабатывается
  const processing = s.uploaded.some((u) => now - u.startedAt < PROCESS_MS);
  useEffect(() => {
    if (!processing) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [processing]);

  const matches = useMemo(() => {
    const up = s.uploaded.map((u) => {
      const m = makeProcessingMatch(u.id, u.title, u.date, u.format);
      return now - u.startedAt >= PROCESS_MS ? { ...m, status: "ready" as const } : m;
    });
    return [...up.reverse(), ...sampleMatches()];
  }, [s.uploaded, now]);

  const progressOf = useCallback(
    (id: string) => {
      const u = s.uploaded.find((x) => x.id === id);
      if (!u) return 1;
      return Math.min(1, (now - u.startedAt) / PROCESS_MS);
    },
    [s.uploaded, now],
  );

  const value: Ctx = {
    ...s,
    matches,
    progressOf,
    signIn: (email) => setS((p) => ({ ...p, signedIn: true, email })),
    signOut: () => setS((p) => ({ ...p, signedIn: false })),
    saveProfile: (profile) => setS((p) => ({ ...p, profile })),
    markGuideSeen: () => setS((p) => ({ ...p, seenGuide: true })),
    addUpload: (u) => {
      setNow(Date.now());
      setS((p) => ({ ...p, uploaded: [...p.uploaded, { ...u, startedAt: Date.now() }] }));
    },
    resetDemo: () => setS({ ...initial, ready: true }),
  };
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

export function useStore() {
  const c = useContext(StoreCtx);
  if (!c) throw new Error("StoreProvider missing");
  return c;
}

export const PROCESS_STEPS = ["Видео загружено", "Нашли корт", "Следим за воланом и игроками", "Режем на розыгрыши", "Считаем статистику", "Пишем советы"];
