// Картинки лендинга: кадры из двух настоящих матчей (игроки согласились их показать).
// Пути выписаны строками целиком: сборка артефакта подменяет их на встроенные картинки.
const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export const IMG = {
  hero: BASE + "/examples/hero-smash.webp",
  m1: BASE + "/examples/m1.webp",
  m2: BASE + "/examples/m2.webp",
};
