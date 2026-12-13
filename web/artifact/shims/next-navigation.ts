import { useMemo } from "react";
import { navigate, useRoute } from "../router";

const router = { push: (href: string) => navigate(href), replace: (href: string) => navigate(href), back: () => history.back(), refresh: () => {}, prefetch: () => {} };

export function useRouter() {
  return router;
}
export function usePathname() {
  return useRoute().path;
}
export function useSearchParams() {
  const { query } = useRoute();
  return useMemo(() => new URLSearchParams(query), [query]);
}
