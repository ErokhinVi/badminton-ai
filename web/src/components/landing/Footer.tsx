import Link from "next/link";

export function Footer() {
  return (
    <footer className="mast">
      <div className="container">
        <p className="mast__name" aria-hidden="true">Badminton AI</p>
        <div className="mast__row">
          <p className="muted">Закрытый тест, 2026</p>
          <nav aria-label="Ссылки в подвале" className="mast__links">
            <Link className="link" href="/privacy/">Конфиденциальность</Link>
            <Link className="link" href="/login/">Войти</Link>
          </nav>
        </div>
      </div>
    </footer>
  );
}
