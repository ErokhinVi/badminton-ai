import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import { hashOf, navigate } from "../router";

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string; children?: ReactNode; prefetch?: boolean; scroll?: boolean };

export default function Link({ href, children, onClick, prefetch: _p, scroll: _s, ...rest }: Props) {
  void _p;
  void _s;
  const [p, q = ""] = href.split("?");
  const path = p.endsWith("/") ? p : `${p}/`;
  const h = hashOf({ path, query: q });
  return (
    <a
      {...rest}
      href={h ? `#${h}` : "#"}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (e.defaultPrevented) return;
        e.preventDefault();
        navigate(href);
      }}
    >
      {children}
    </a>
  );
}
