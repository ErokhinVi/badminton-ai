import Link from "next/link";
import { Wordmark } from "@/components/site/Wordmark";
import "@/styles/landing.css";

export default function NotFound() {
  return (
    <>
      <header className="site-nav"><div className="container site-nav__row"><Wordmark /></div></header>
      <main id="main" className="container lost">
        <svg viewBox="0 0 400 160" className="lost__pic" role="img" aria-label="Волан улетел за линию корта">
          <line x1="20" y1="120" x2="300" y2="120" className="lost__line" />
          <line x1="300" y1="112" x2="300" y2="128" className="lost__line" />
          <path d="M40 116 Q 220 -30 352 96" className="lost__arc" />
          <circle cx="352" cy="100" r="7" className="lost__shuttle" />
        </svg>
        <h1>Аут. Такой страницы нет</h1>
        <p className="ink-2">Ссылка устарела или в ней опечатка.</p>
        <Link href="/" className="btn btn--primary">На главную</Link>
      </main>
    </>
  );
}
