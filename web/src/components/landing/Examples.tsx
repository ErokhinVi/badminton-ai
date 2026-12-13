import Link from "next/link";
import { IMG } from "./assets";

const MATCHES = [
  { id: "m1", title: "Матч 1", line: "Парная игра против двух девушек, 19 минут видео", img: IMG.m1, alt: "Кадр из матча 1" },
  { id: "m2", title: "Матч 2", line: "Парная игра против смешанной пары, 29 минут видео", img: IMG.m2, alt: "Кадр из матча 2" },
];

export function Examples() {
  return (
    <section className="examples" id="examples" aria-labelledby="examples-title">
      <div className="container">
        <div className="examples__head" data-reveal>
          <h2 id="examples-title">Два настоящих матча</h2>
          <p className="lead examples__lead">Это наши игры в клубе, игроки разрешили их показать. Разборы открываются без входа.</p>
        </div>
        <ul className="examples__list">
          {MATCHES.map((m, i) => (
            <li key={m.id} data-reveal style={{ ["--i" as string]: i }}>
              <Link href={`/app/match/?id=${m.id}`} prefetch={false} className="example">
                <img className="example__img" src={m.img} width={960} height={540} loading="lazy" decoding="async" alt={m.alt} />
                <span className="example__body">
                  <span className="example__title">{m.title}</span>
                  <span className="example__line">{m.line}</span>
                  <span className="example__go">Открыть разбор</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
