"use client";

import { useMemo, useState } from "react";
import { Pause, Play } from "@phosphor-icons/react";
import { RallyReplay } from "@/components/court/RallyReplay";
import { fmt, sampleMatches } from "@/lib/data";

export function HeroCourt() {
  const match = sampleMatches()[0];
  const insight = match.insights[0];
  const rallies = useMemo(() => insight.rallyIds.map((id) => match.rallies.find((r) => r.id === id)!).filter((r) => r.shots.length >= 4).slice(0, 8), [match, insight]);
  const [k, setK] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [shown, setShown] = useState(false);
  const rally = rallies[k % rallies.length];

  const marks = useMemo(() => {
    if (!shown) return undefined;
    const ids = new Set(insight.rallyIds);
    return match.rallies.filter((r) => r.winner === "them").map((r) => ({ at: r.end, strong: ids.has(r.id) }));
  }, [shown, insight, match]);

  return (
    <figure className="hero-court" data-slot="hero" data-kind="product" data-alt="Запись настоящего матча с разметкой розыгрышей">
      <div className="hero-court__stage">
        <RallyReplay
          rally={rally}
          names={match.names}
          playing={playing}
          speed={1}
          label={`Повтор розыгрыша ${rally.id} на схеме корта, вид сверху`}
          onEnd={() => setTimeout(() => setK((x) => x + 1), 900)}
          marks={marks}
        />
        <button type="button" className="btn btn--quiet btn--icon hero-court__pause" onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Остановить повтор" : "Продолжить повтор"}>
          {playing ? <Pause size={18} weight="bold" /> : <Play size={18} weight="bold" />}
        </button>
      </div>
      <div className="hero-court__fact">
        <button type="button" className="hero-court__figure" aria-pressed={shown} onClick={() => setShown((s) => !s)}>
          <span className="figure">{insight.value}</span>
          <span className="hero-court__text">{insight.text}</span>
        </button>
        <figcaption className="hero-court__caption">
          {shown ? `На корте отмечены концы всех ${match.rallies.filter((r) => r.winner === "them").length} проигранных розыгрышей, золотом те, что ушли за спину.` : `Пример разбора: пара, ${match.rallies.length} ${fmt.plural(match.rallies.length, "розыгрыш", "розыгрыша", "розыгрышей")}. Нажмите на цифру.`}
        </figcaption>
      </div>
    </figure>
  );
}
