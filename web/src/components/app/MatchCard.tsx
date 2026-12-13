"use client";

import { useState } from "react";
import Link from "next/link";
import { Court } from "@/components/court/Court";
import { source } from "@/lib/backend";
import { fmt } from "@/lib/format";
import type { MatchSummary } from "@/lib/types";
import { MatchStatus, STATUS_LABEL } from "./Processing";

export function Games({ games, size = "md" }: { games: [number, number][]; size?: "md" | "lg" }) {
  if (!games.length) return null;
  return (
    <p className={`games games--${size}`} aria-label={`Счет по геймам ${fmt.games(games)}`}>
      {games.map(([a, b], i) => (
        <span key={i} className="games__game" data-won={a > b}>
          <span className="games__n">{a}</span>
          <span className="games__sep" aria-hidden="true">:</span>
          <span className="games__n">{b}</span>
        </span>
      ))}
    </p>
  );
}

export function matchMeta(m: MatchSummary) {
  const parts = [fmt.date(m.date), m.format === "doubles" ? "пара" : "одиночка"];
  if (m.minutes) parts.push(`${Math.round(m.minutes)} мин`);
  return parts.join(", ");
}

function Poster({ m }: { m: MatchSummary }) {
  const [broken, setBroken] = useState(false);
  if (m.poster && !broken) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={source().media(m.poster)} alt="" decoding="async" onError={() => setBroken(true)} className="mcard__img" />;
  }
  return <Court label="" dots={false} className="mcard__court" />;
}

export function MatchCard({ m, onSetup, canEdit }: { m: MatchSummary; onSetup: () => void; canEdit: boolean }) {
  const ready = m.status === "ready";
  return (
    <li className="mcard" data-status={m.status}>
      <div className="mcard__pic" aria-hidden="true">
        <Poster m={m} />
        {!ready && <span className="mcard__state">{STATUS_LABEL[m.status]}</span>}
      </div>
      <div className="mcard__body">
        <h3 className="mcard__title">
          {ready ? <Link href={`/app/match/?id=${encodeURIComponent(m.id)}`} className="mcard__link">{m.title}</Link> : m.title}
        </h3>
        <p className="muted mcard__meta">{matchMeta(m)}</p>
        {ready ? (
          <div className="mcard__score">
            <Games games={m.games} />
            {m.won !== null && <span className="mcard__result" data-won={m.won}>{m.won ? "Победа" : "Поражение"}</span>}
          </div>
        ) : (
          <MatchStatus m={m} onSetup={onSetup} canEdit={canEdit} />
        )}
      </div>
    </li>
  );
}

export function CardSkeletons({ n = 3 }: { n?: number }) {
  return (
    <ul className="mgrid" aria-busy="true" aria-label="Загружаем матчи">
      {Array.from({ length: n }).map((_, i) => (
        <li key={i} className="mcard mcard--skeleton">
          <div className="mcard__pic skeleton" />
          <div className="mcard__body">
            <div className="skeleton" style={{ blockSize: 24, inlineSize: "70%" }} />
            <div className="skeleton" style={{ blockSize: 16, inlineSize: "45%" }} />
            <div className="skeleton" style={{ blockSize: 32, inlineSize: "60%" }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
