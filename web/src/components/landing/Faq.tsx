const QA = [
  { q: "Какой телефон нужен?", a: "Любой, который снимает 1080p. Если умеет 60 кадров в секунду, лучше включить." },
  { q: "Куда ставить телефон?", a: "За задней линией по центру, на штатив высотой полтора-два метра. Весь корт должен быть в кадре." },
  { q: "Работает ли для пар?", a: "Да. Попросим отметить вас и партнера на кадре, дальше мы следим за обоими." },
  { q: "Кто видит мои видео?", a: "Только вы. Для обучения модели видео берем лишь с вашего отдельного согласия в профиле." },
];

export function Faq() {
  return (
    <section className="faq" aria-labelledby="faq-title">
      <div className="container faq__grid">
        <h2 id="faq-title">Вопросы</h2>
        <div className="faq__list">
          {QA.map((x) => (
            <details key={x.q} className="faq__item">
              <summary>{x.q}</summary>
              <p className="ink-2">{x.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
