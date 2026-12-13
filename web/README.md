# Badminton AI: кликабельный прототип

Веб-приложение по дизайн-спеке `docs/design/design-spec.md`. Все данные тестовые и живут в браузере, бэкенда нет.

```bash
cd web
npm install
npm run dev      # http://localhost:3000
npm run build    # статическая сборка в web/out
```

Вход: любая почта и любой код из шести цифр. «Сбросить демо» в профиле возвращает прототип в начальное состояние.

После мержа в `main` сборка выкладывается на GitHub Pages workflow-ом `.github/workflows/pages.yml`. Один раз нужно включить Pages: Settings → Pages → Source: GitHub Actions.

Стек: Next.js 16 (статический экспорт), React 19, обычный CSS на токенах (`src/styles/tokens.css`), Lenis для плавного скролла на лендинге, иконки Phosphor. Шрифты Prata и Manrope через `next/font`.
