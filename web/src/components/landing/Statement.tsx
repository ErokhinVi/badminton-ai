const TEXT = "Каждый совет взят из вашего матча. Нажмите на цифру, и откроется розыгрыш, где это случилось.";

export function Statement() {
  const words = TEXT.split(" ");
  return (
    <section className="statement" aria-label="Главная мысль">
      <div className="container">
        <p className="statement__text">
          {words.map((w, i) => (
            <span key={i} className="statement__word" style={{ ["--i" as string]: i / words.length }}>
              {w}{i < words.length - 1 ? " " : ""}
            </span>
          ))}
        </p>
      </div>
    </section>
  );
}
