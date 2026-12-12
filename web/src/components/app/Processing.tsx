"use client";

import { Check } from "@phosphor-icons/react";
import { PROCESS_STEPS } from "@/lib/store";

export function ProcessSteps({ progress }: { progress: number }) {
  const cur = Math.min(PROCESS_STEPS.length - 1, Math.floor(progress * PROCESS_STEPS.length));
  return (
    <ol className="steps" aria-label="Шаги анализа">
      {PROCESS_STEPS.map((s, i) => {
        const state = i < cur || progress >= 1 ? "done" : i === cur ? "now" : "next";
        return (
          <li key={s} className="steps__item" data-state={state} aria-current={state === "now" ? "step" : undefined}>
            <span className="steps__mark" aria-hidden="true">{state === "done" ? <Check size={14} weight="bold" /> : null}</span>
            {s}
          </li>
        );
      })}
    </ol>
  );
}

export function leftText(progress: number, totalMin = 40) {
  const left = Math.max(1, Math.round((1 - progress) * totalMin));
  return `Осталось около ${left} мин`;
}
