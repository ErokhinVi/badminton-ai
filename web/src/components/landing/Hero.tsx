import Link from "next/link";
import { IMG } from "./assets";

// Полет волана на кадре: точки TrackNetV3 из матча 2 (IMG_6325, 389,8-390,2 с, кадры 293-306 от 380 с),
// пересчитанные в координаты кадра 1296x864 (обрезка 480,216 от 1920x1080). Кадр 296 модель не нашла,
// поэтому это два отрезка: между ними линию не тянем, как и в плеере отчета.
const SEGMENTS: [number, number][][] = [
  [[264, 174], [300, 200], [338, 226]],
  [[414, 290], [448, 322], [482, 354], [519, 393], [555, 429], [593, 472], [628, 515], [660, 560], [694, 607], [716, 637]],
];
const LANDING: [number, number] = [716, 637];

export function Hero() {
  let k = 0;
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="container hero__grid">
        <div className="hero__copy">
          <h1 id="hero-title" className="hero__title">Badminton AI</h1>
          <p className="lead hero__lead">Разбор любительского матча по видео с телефона: розыгрыши, зоны и советы.</p>
          <div className="hero__actions">
            <Link href="/login/" prefetch={false} className="btn btn--primary">Разобрать свой матч</Link>
            <Link href="/app/match/?id=m2" prefetch={false} className="btn btn--quiet">Открыть пример</Link>
          </div>
        </div>
        <figure className="hero__shot shot">
          <div className="shot__frame">
            <img
              className="shot__img"
              src={IMG.hero}
              width={1296}
              height={864}
              fetchPriority="high"
              decoding="async"
              alt="Кадр из матча 2: соперник в красной футболке в выпаде не достает волан после смэша"
            />
            <svg className="shot__trace" viewBox="0 0 1296 864" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
              {SEGMENTS.map((seg, i) => (
                <polyline key={i} className="shot__path" points={seg.map((p) => p.join(",")).join(" ")} />
              ))}
              {SEGMENTS.flat().map(([x, y]) => (
                <circle key={`${x}-${y}`} className="shot__dot" cx={x} cy={y} r={7} style={{ ["--i" as string]: k++ }} />
              ))}
              <circle className="shot__ring" cx={LANDING[0]} cy={LANDING[1]} r={30} />
            </svg>
          </div>
          <figcaption className="shot__caption">
            Матч 2, первый гейм, счет 16:13. Смэш в центр между соперниками. Точками отмечен волан там, где его нашла модель, кольцом место падения.
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
