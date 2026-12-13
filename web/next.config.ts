import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
// Сервер для next dev: /api и /media проксируем на FastAPI. В сборке (static export) прокси нет:
// там фронт и API отдает один сервер, а адрес API задает NEXT_PUBLIC_API_BASE.
const devApi = process.env.BAI_DEV_API ?? "http://localhost:8000";

const base: NextConfig = {
  basePath,
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
};

export default function config(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    return {
      ...base,
      // иначе POST /api/auth/verify сначала уедет редиректом на /api/auth/verify/
      skipTrailingSlashRedirect: true,
      async rewrites() {
        return [
          { source: "/api/:path*", destination: `${devApi}/api/:path*` },
          { source: "/media/:path*", destination: `${devApi}/media/:path*` },
        ];
      },
    };
  }
  return { ...base, output: "export" };
}
