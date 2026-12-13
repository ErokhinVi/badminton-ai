import m2 from "../../../public/demo/m2.json";

type StripRally = { t0: number; t1: number; game: number; winner: "us" | "them" | null };

const PARTS = [
  { term: "Розыгрыши", text: "Матч разрезан на розыгрыши без пауз. Нажмите на любой: видео начнется с подачи, поверх него полет волана." },
  { term: "Зоны", text: "Половина корта разбита на девять клеток. В каждой число: сколько очков закончилось именно там." },
  { term: "Советы", text: "За каждым советом стоит цифра из вашего матча и розыгрыши, где это видно." },
];

/** Матч 2 целиком по времени: каждый розыгрыш на своем месте, как полоса под плеером в отчете. */
function MatchStrip() {
  const rallies = (m2.rallies as StripRally[]).filter((r) => r.t1 > r.t0);
  if (!rallies.length) return null;
  const total = (m2 as { demo_window?: { duration: number } | null }).demo_window?.duration || m2.coverage?.total_s || Math.max(...rallies.map((r) => r.t1));
  const x = (t: number) => (t / total) * 1000;
  const games = rallies.filter((r, i) => i === 0 || r.game !== rallies[i - 1].game);
  const won = rallies.filter((r) => r.winner === "us").length;
  return (
    <figure className="strip" data-reveal>
      <svg className="strip__svg" viewBox="0 0 1000 64" preserveAspectRatio="none" role="img" aria-label={`График матча 2: ${rallies.length} розыгрышей по времени, выиграно ${won}`}>
        {games.map((g) => (
          <line key={`g${g.game}`} className="strip__game" x1={x(g.t0) - 1.5} x2={x(g.t0) - 1.5} y1={0} y2={64} />
        ))}
        {rallies.map((r, i) => (
          <rect key={i} className="strip__rally" data-w={r.winner ?? "none"} x={x(r.t0)} y={18} width={Math.max(1.6, x(r.t1) - x(r.t0))} height={40} />
        ))}
      </svg>
      <div className="strip__games" aria-hidden="true">
        {games.map((g) => (
          <span key={g.game} style={{ insetInlineStart: `${(g.t0 / total) * 100}%` }}>Гейм {g.game}</span>
        ))}
      </div>
      <figcaption className="strip__caption">Матч 2 по времени: каждая полоска это розыгрыш, золотом очки, которые выиграла наша пара</figcaption>
    </figure>
  );
}

export function Inside() {
  return (
    <section className="inside" id="inside" aria-labelledby="inside-title">
      <div className="container">
        <h2 id="inside-title" className="inside__title" data-reveal>Что будет в отчете</h2>
        <MatchStrip />
        <dl className="inside__list">
          {PARTS.map((p, i) => (
            <div key={p.term} className="inside__row" data-reveal style={{ ["--i" as string]: i }}>
              <dt className="inside__term">{p.term}</dt>
              <dd className="inside__text">{p.text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
