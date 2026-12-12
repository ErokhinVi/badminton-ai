import Link from "next/link";

export function Wordmark({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="wordmark" aria-label="Badminton AI, на главную">
      <span className="wordmark__mark" aria-hidden="true" />
      Badminton AI
    </Link>
  );
}
