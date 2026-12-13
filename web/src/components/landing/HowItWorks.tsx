import { Court } from "@/components/court/Court";
import { COURT } from "@/lib/geometry";

const { length: L, width: W, net: N } = COURT;

const STEPS = [
  { title: "Снимите матч", text: "Сбоку у стойки сетки или за задней линией, весь корт в кадре." },
  { title: "Загрузите видео", text: "Файл MP4 или MOV с телефона или компьютера." },
  { title: "Отметьте себя и корт", text: "Нажмите на себя и партнера на кадре, поправьте углы корта." },
  { title: "Откройте отчет", text: "Разбор идет на сервере, вкладку можно закрыть. Матч появится в списке." },
];

export function HowItWorks() {
  return (
    <section className="how" id="how" aria-labelledby="how-title">
      <div className="container how__grid">
        <div className="how__aside">
          <h2 id="how-title" data-reveal>От записи до отчета</h2>
          <figure className="how__shots" data-reveal style={{ ["--i" as string]: 1 }}>
            <div className="how__pics">
              <Court label="Телефон сбоку у стойки сетки снимает весь корт" dots={false} className="how__court">
                <polygon points={`${N},${W + 1.1} -0.3,-0.3 ${L + 0.3},-0.3`} className="how__fov" />
                <circle cx={N} cy={W + 1.1} r={0.34} className="how__cam" />
              </Court>
              <Court label="Телефон за задней линией по центру снимает весь корт" dots={false} className="how__court">
                <polygon points={`-1.1,${W / 2} ${L + 0.3},-0.3 ${L + 0.3},${W + 0.3}`} className="how__fov" />
                <circle cx={-1.1} cy={W / 2} r={0.34} className="how__cam" />
              </Court>
            </div>
            <figcaption className="how__caption">Где поставить телефон: сбоку у стойки сетки или по центру за задней линией</figcaption>
          </figure>
        </div>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className="step" data-reveal style={{ ["--i" as string]: i }}>
              <span className="step__n" aria-hidden="true">{i + 1}</span>
              <h3 className="step__title">{s.title}</h3>
              <p className="step__text">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
