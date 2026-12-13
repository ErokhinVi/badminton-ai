"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export function useReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduce(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduce;
}

export function useInView(ref: RefObject<Element | null>, rootMargin = "0px") {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, rootMargin]);
  return inView;
}

export function useMediaQuery(q: string) {
  const [m, setM] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

export type Async<T> = { data: T | undefined; error: string; loading: boolean; reload: () => void; set: (v: T) => void };

/** Загрузка данных с перезапросом. Ответ старого запроса не перетирает новый. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], toMessage: (e: unknown) => string): Async<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    const my = ++seq.current;
    setLoading(true);
    fn()
      .then((v) => {
        if (my !== seq.current) return;
        setData(v);
        setError("");
      })
      .catch((e) => {
        if (my !== seq.current) return;
        setError(toMessage(e));
      })
      .finally(() => {
        if (my === seq.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, set: setData };
}

/** Повторять fn раз в ms, пока active. Вкладка в фоне не опрашивает сервер. */
export function usePoll(fn: () => void, ms: number, active: boolean) {
  const cb = useRef(fn);
  cb.current = fn;
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") cb.current();
    }, ms);
    return () => window.clearInterval(id);
  }, [ms, active]);
}
