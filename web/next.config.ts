import type { NextConfig } from "next"
import filmPath from "./scripts/film-path.cjs"

const config: NextConfig = {
  env: { NEXT_PUBLIC_COVER_FILM: process.env.NODE_ENV === "production" ? filmPath("public/cover") : "/cover" },
  output: "export",
  trailingSlash: true,
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || "",
  images: { unoptimized: true },
  devIndicators: false,
}
export default config
