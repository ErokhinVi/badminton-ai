import Link from "next/link";
import { Wordmark } from "@/components/site/Wordmark";

export default function NotFound() {
  return (
    <>
      <header className="site-nav"><div className="container site-nav__row"><Wordmark /></div></header>
      <main id="main" className="container lost">
        <svg viewBox="0 0 400 160" className="lost__pic" role="img" aria-label="Волан перелетел заднюю линию корта">
          <line x1="20" y1="120" x2="300" y2="120" className="lost__line" />
          <line x1="300" y1="110" x2="300" y2="130" className="lost__line" />
          <path d="M40 116 Q 220 -30 352 112" className="lost__arc" />
          <circle cx="352" cy="118" r="5" className="lost__shuttle" />
          <circle cx="352" cy="118" r="14" className="lost__ring" />
        </svg>
        <h1>Аут. Такой страницы нет</h1>
        <p className="lead">Ссылка устарела или в ней опечатка.</p>
        <Link href="/" prefetch={false} className="btn btn--primary">На главную</Link>
      </main>
    </>
  );
}
