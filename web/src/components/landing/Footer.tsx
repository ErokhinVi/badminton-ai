import Link from "next/link";
import { Wordmark } from "@/components/site/Wordmark";

export function Footer() {
  return (
    <footer className="mast">
      <div className="container mast__row">
        <div className="mast__brand">
          <Wordmark />
          <p className="mast__note">Разбор любительских матчей по бадминтону. Закрытый тест, 2026</p>
        </div>
        <nav aria-label="Ссылки в подвале" className="mast__links">
          <Link className="link" href="/privacy/" prefetch={false}>Конфиденциальность</Link>
          <Link className="link" href="/login/" prefetch={false}>Войти</Link>
        </nav>
      </div>
    </footer>
  );
}
