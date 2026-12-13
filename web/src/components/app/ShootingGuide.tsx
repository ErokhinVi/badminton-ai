import { Court } from "@/components/court/Court";
import { COURT } from "@/lib/geometry";

const { length: L, width: W, net: N } = COURT;

/** Как снимать: показываем при первой загрузке и по ссылке «Как снимать». */
export function ShootingGuide() {
  return (
    <section className="guide" aria-labelledby="guide-title">
      <h3 id="guide-title" className="guide__title">Как снимать</h3>
      <div className="guide__pics">
        <figure className="guide__pic">
          <Court label="Телефон сбоку у стойки сетки снимает весь корт" dots={false}>
            <polygon points={`${N},${W + 1.1} -0.3,-0.3 ${L + 0.3},-0.3`} className="guide__fov" />
            <circle cx={N} cy={W + 1.1} r={0.32} className="guide__cam" />
          </Court>
          <figcaption>Сбоку у сетки</figcaption>
        </figure>
        <figure className="guide__pic">
          <Court label="Телефон за задней линией по центру снимает весь корт" dots={false}>
            <polygon points={`-1.1,${W / 2} ${L + 0.3},-0.3 ${L + 0.3},${W + 0.3}`} className="guide__fov" />
            <circle cx={-1.1} cy={W / 2} r={0.32} className="guide__cam" />
          </Court>
          <figcaption>За задней линией</figcaption>
        </figure>
      </div>
      <ul className="guide__rules">
        <li>Телефон горизонтально, на штативе или у стойки</li>
        <li>Весь корт в кадре, все четыре угла</li>
        <li>Не двигайте телефон во время игры</li>
      </ul>
    </section>
  );
}
