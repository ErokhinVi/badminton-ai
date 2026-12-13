"use client";

import { Play } from "@phosphor-icons/react";
import { fmt } from "@/lib/format";
import type { Insight } from "@/lib/types";

export function AdvicePanel({ insights, onOpen }: { insights: Insight[]; onOpen: (i: Insight) => void }) {
  if (!insights.length)
    return (
      <div className="panel stub">
        <h3 className="stub__title">Советов пока нет</h3>
        <p className="ink-2">Совет появляется, только когда за ним стоит цифра из матча. Здесь таких закономерностей не нашли.</p>
      </div>
    );
  return (
    <div className="advice">
      {insights.map((i) => (
        <article key={i.key} className="advice-card">
          <p className="advice-card__fact"><span className="figure">{i.value}</span> {i.text}</p>
          <p className="ink-2">{i.detail}</p>
          {i.drill && (
            <div className="advice-card__drill">
              <h3>{i.drill.name}</h3>
              <p className="ink-2">{i.drill.how}</p>
              {i.drill.minutes > 0 && <p className="muted num">{fmt.count(i.drill.minutes, "минута", "минуты", "минут")}</p>}
            </div>
          )}
          {i.rally_ids.length > 0 && (
            <div>
              <button type="button" className="btn btn--quiet btn--sm" onClick={() => onOpen(i)}>
                <Play size={16} weight="fill" aria-hidden="true" /> Показать {fmt.count(i.rally_ids.length, "розыгрыш", "розыгрыша", "розыгрышей")}
              </button>
            </div>
          )}
        </article>
      ))}
      <p className="muted advice__foot">Каждый совет посчитан по розыгрышам этого матча.</p>
    </div>
  );
}
