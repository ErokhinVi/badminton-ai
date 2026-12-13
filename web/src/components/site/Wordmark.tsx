import Link from "next/link";

/** Знак: название узким шрифтом табло и золотое кольцо, как место падения волана в разборе. */
export function Wordmark({ href = "/" }: { href?: string }) {
  return (
    // Главная со своими стилями и кадром первого экрана: без предзагрузки, иначе браузер ругается на неиспользованный preload.
    <Link href={href} prefetch={href === "/" ? false : undefined} className="wordmark" aria-label="Badminton AI, на главную">
      <span className="wordmark__mark" aria-hidden="true" />
      Badminton AI
    </Link>
  );
}
