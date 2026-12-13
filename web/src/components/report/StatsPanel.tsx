"use client";

import { ZoneGrid } from "@/components/court/ZoneGrid";
import { fmt } from "@/lib/format";
import { zoneRallies } from "@/lib/report";
import type { ByEndKey, MatchReport, PlayerId, ZoneGrid as Grid } from "@/lib/types";

type Props = { report: MatchReport; onOpen: (ids: number[], label: string) => void };

const WON_BY: [ByEndKey, string][] = [
  ["our_winner", "Наш удар в корт"],
  ["their_error_net", "Они в сетку"],
  ["their_error_out", "Их аут"],
  ["their_fault", "Их нарушение"],
];
const LOST_BY: [ByEndKey, string][] = [
  ["their_winner", "Их удар в корт"],
  ["our_error_net", "Мы в сетку"],
  ["our_error_out", "Наш аут"],
  ["our_fault", "Наше нарушение"],
];
const POINTS: [string, string, string] = ["очко", "очка", "очков"];

function Bars({ rows, total }: { rows: [string, number][]; total: number }) {
  return (
    <ul className="bars">
      {rows.map(([label, n]) => (
        <li key={label} className="bars__row">
          <span className="bars__label">{label}</span>
          <span className="bars__track" aria-hidden="true"><span className="bars__fill" style={{ transform: `scaleX(${total ? n / total : 0})` }} /></span>
          <span className="bars__value num">{n}<span className="muted"> {fmt.pct(n, total)}%</span></span>
        </li>
      ))}
    </ul>
  );
}

function sumGrid(g: Grid) {
  return g.counts.flat().reduce((a, b) => a + b, 0);
}

export function StatsPanel({ report, onOpen }: Props) {
  const s = report.stats;
  if (!s)
    return (
      <div className="panel stub">
        <h3 className="stub__title">Статистики по этому матчу нет</h3>
        <p className="ink-2">Для нее нужны удары и места падения волана. В этом разборе есть только розыгрыши: кто выиграл и как закончился каждый. Их можно посмотреть во вкладке «Розыгрыши».</p>
      </div>
    );

  const idsFor = (kind: "lost" | "won", g: Grid) => (row: number, col: number) => {
    const ids = zoneRallies(report.rallies, kind, row, col);
    // ссылку даем, только если наш подсчет совпал с отчетом: иначе это была бы догадка
    return ids.length === (g.counts[row]?.[col] ?? -1) ? ids : null;
  };
  const won = s.points_won;
  const lost = s.points_lost;
  const unknownEnd = s.by_end.unknown ?? 0;
  const ourServes = s.serve.our_serves ?? 0;
  const theirServes = s.serve.their_serves ?? 0;
  const wonOur = s.serve.won_on_our_serve ?? 0;
  const wonTheir = s.serve.won_on_their_serve ?? 0;
  const fb = s.formation?.front_back;
  const sbs = s.formation?.side_by_side;
  const PLAYER_ORDER: PlayerId[] = ["me", "partner", "opp1", "opp2"];
  const players = [...s.players].sort((a, b) => PLAYER_ORDER.indexOf(a.id) - PLAYER_ORDER.indexOf(b.id));

  return (
    <div className="stats">
      <section className="panel stat" aria-labelledby="st-lost">
        <h3 id="st-lost">Куда падал волан, когда мы теряли очко</h3>
        <p className="muted stat__note">Наша половина, вид из-за нашей задней линии. Только розыгрыши, где волан упал в корт: {s.lost_zones.total}</p>
        <ZoneGrid grid={s.lost_zones} half="us" idsFor={idsFor("lost", s.lost_zones)} onOpen={(ids, label) => onOpen(ids, `Проиграли, волан упал у нас: ${label}`)} unit={["розыгрыш", "розыгрыша", "розыгрышей"]} />
        {sumGrid(s.lost_zones) === 0 && <p className="muted stat__note">Таких розыгрышей не нашли</p>}
      </section>

      <section className="panel stat" aria-labelledby="st-won">
        <h3 id="st-won">Куда мы выигрывали очко</h3>
        <p className="muted stat__note">Их половина, вид с нашей стороны. Только розыгрыши, где волан упал в корт: {s.won_zones.total}</p>
        <ZoneGrid grid={s.won_zones} half="them" idsFor={idsFor("won", s.won_zones)} onOpen={(ids, label) => onOpen(ids, `Выиграли, волан упал у них: ${label}`)} unit={["розыгрыш", "розыгрыша", "розыгрышей"]} />
        {sumGrid(s.won_zones) === 0 && <p className="muted stat__note">Таких розыгрышей не нашли</p>}
      </section>

      <section className="panel stat" aria-labelledby="st-end">
        <h3 id="st-end">Как заканчивались очки</h3>
        <div className="stat__two">
          <div>
            <h4 className="stat__sub">Выиграли {fmt.count(won, ...POINTS)}</h4>
            <Bars rows={WON_BY.map(([k, l]) => [l, s.by_end[k] ?? 0])} total={won} />
          </div>
          <div>
            <h4 className="stat__sub">Проиграли {fmt.count(lost, ...POINTS)}</h4>
            <Bars rows={LOST_BY.map(([k, l]) => [l, s.by_end[k] ?? 0])} total={lost} />
          </div>
        </div>
        {unknownEnd > 0 && <p className="muted stat__note">Еще в {fmt.count(unknownEnd, "розыгрыше", "розыгрышах", "розыгрышах")} не видно, как он закончился</p>}
      </section>

      <section className="panel stat" aria-labelledby="st-len">
        <h3 id="st-len">Длина розыгрышей</h3>
        <p className="muted stat__note">Сколько ударов в розыгрыше и как часто такие выигрываем</p>
        {s.rally_len_hist.length ? (
          <ul className="bars">
            {s.rally_len_hist.map(([label, w, l]) => (
              <li key={label} className="bars__row">
                <span className="bars__label num">{label}</span>
                <span className="bars__track" aria-hidden="true"><span className="bars__fill" style={{ transform: `scaleX(${w + l ? w / (w + l) : 0})` }} /></span>
                <span className="bars__value num">{w} из {w + l}<span className="muted"> {fmt.pct(w, w + l)}%</span></span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Удары в розыгрышах не посчитали</p>
        )}
      </section>

      <section className="panel stat" aria-labelledby="st-serve">
        <h3 id="st-serve">Подача и прием</h3>
        <dl className="duo">
          <div>
            <dt>На своей подаче</dt>
            <dd className="figure num">{ourServes ? `${fmt.pct(wonOur, ourServes)}%` : "нет данных"}</dd>
            <dd className="muted num">выиграли {wonOur} из {ourServes}</dd>
          </div>
          <div>
            <dt>На их подаче</dt>
            <dd className="figure num">{theirServes ? `${fmt.pct(wonTheir, theirServes)}%` : "нет данных"}</dd>
            <dd className="muted num">выиграли {wonTheir} из {theirServes}</dd>
          </div>
        </dl>
      </section>

      {report.format === "doubles" && typeof fb === "number" && typeof sbs === "number" && (
        <section className="panel stat" aria-labelledby="st-form">
          <h3 id="st-form">Строй пары</h3>
          <p className="muted stat__note">Доля времени в розыгрышах</p>
          <div className="fbar" role="img" aria-label={`Один впереди, другой сзади ${Math.round(fb * 100)}% времени, бок о бок ${Math.round(sbs * 100)}%`}>
            <span className="fbar__part fbar__part--accent" style={{ inlineSize: `${(fb / Math.max(1e-9, fb + sbs)) * 100}%` }} />
            <span className="fbar__part" style={{ inlineSize: `${(sbs / Math.max(1e-9, fb + sbs)) * 100}%` }} />
          </div>
          <p className="fbar__legend">
            <span><i className="fbar__key fbar__key--accent" aria-hidden="true" />Один впереди, другой сзади, {Math.round(fb * 100)}%</span>
            <span><i className="fbar__key" aria-hidden="true" />Бок о бок, {Math.round(sbs * 100)}%</span>
          </p>
        </section>
      )}

      {players.length > 0 && (
        <section className="panel stat stat--wide" aria-labelledby="st-players">
          <h3 id="st-players">Игроки</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Игрок</th>
                  <th scope="col" className="num">Удары</th>
                  <th scope="col" className="num">Победные</th>
                  <th scope="col" className="num">Ошибки</th>
                  <th scope="col" className="num">Пробег</th>
                </tr>
              </thead>
              <tbody>
                {players.map((p) => (
                  <tr key={p.id} data-player={p.id}>
                    <th scope="row"><span className="who" data-player={p.id} aria-hidden="true" />{p.name || report.names[p.id] || p.id}</th>
                    <td className="num">{p.shots}</td>
                    <td className="num">{p.winners}</td>
                    <td className="num">{p.errors}</td>
                    <td className="num">{Math.round(p.distance_m)} м</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h4 className="stat__sub">Где стояли</h4>
          <p className="muted stat__note">Каждый на своей половине, сетка сверху. В клетке доля времени</p>
          <div className="heats">
            {players.map((p) => (
              <figure key={p.id} className="heats__one">
                <figcaption><span className="who" data-player={p.id} aria-hidden="true" />{p.name || report.names[p.id] || p.id}</figcaption>
                <ZoneGrid grid={p.heat} half="us" mode="share" unit={["отметка", "отметки", "отметок"]} />
              </figure>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
