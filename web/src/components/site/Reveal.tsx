"use client";

import { useEffect } from "react";

/**
 * Появление блоков при прокрутке. По умолчанию все видно: прячем только то, что ниже экрана,
 * и только когда работает скрипт и человек не просил убрать движение.
 */
export function Reveal() {
  useEffect(() => {
    const root = document.documentElement;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
    root.classList.add("js");
    const items = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.remove("is-pending");
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -12% 0px", threshold: 0.01 },
    );
    for (const el of items) {
      if (el.getBoundingClientRect().top < window.innerHeight * 0.92) continue;
      el.classList.add("is-pending");
      io.observe(el);
    }
    return () => {
      io.disconnect();
      for (const el of items) el.classList.remove("is-pending");
    };
  }, []);
  return null;
}
