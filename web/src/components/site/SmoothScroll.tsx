"use client";

import { useEffect } from "react";
import Lenis from "lenis";

type Scroller = { scrollTo: (target: HTMLElement, opts?: { offset?: number }) => void };
declare global {
  interface Window {
    __baiLenis?: Scroller;
  }
}

/** Высота шапки лендинга: на столько не доезжаем до начала раздела. */
export const NAV_OFFSET = 88;

// Плавный скролл только на лендинге и только если человек не просил убрать движение.
export function SmoothScroll() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const lenis = new Lenis({ duration: 1.1, smoothWheel: true });
    window.__baiLenis = lenis as unknown as Scroller;
    let raf = 0;
    const tick = (t: number) => {
      lenis.raf(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    document.documentElement.classList.add("lenis");
    return () => {
      cancelAnimationFrame(raf);
      lenis.destroy();
      delete window.__baiLenis;
      document.documentElement.classList.remove("lenis");
    };
  }, []);
  return null;
}

/** Прокрутка к разделу страницы без смены адреса (в артефакте адрес занят маршрутом). */
export function scrollToSection(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const lenis = window.__baiLenis;
  if (lenis) lenis.scrollTo(el, { offset: -NAV_OFFSET });
  else {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - NAV_OFFSET, behavior: reduce ? "auto" : "smooth" });
  }
  const focusable = el.querySelector<HTMLElement>("h2");
  if (focusable) {
    focusable.setAttribute("tabindex", "-1");
    focusable.focus({ preventScroll: true });
  }
}
