"use client";

import type { ReactNode } from "react";
import { scrollToSection } from "@/components/site/SmoothScroll";

/** Ссылка на раздел этой же страницы: плавно доезжаем и не трогаем адрес. */
export function SectionLink({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={`#${to}`}
      className={className}
      onClick={(e) => {
        e.preventDefault();
        scrollToSection(to);
      }}
    >
      {children}
    </a>
  );
}
