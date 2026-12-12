# badminton-ai

AI-видеоанализ для бадминтона, потом для всех ракеточных.
Старт: снимаем с телефона. Потом: камеры на кортах клубов.

Пока тут только мысли и исследование, кода нет.

- [Спека v0.1](docs/spec.md): что решили и что открыто
- [Дизайн-спека веб-приложения](docs/design/design-spec.md): экраны, стиль, движение, тексты
- [Отчет по рынку](docs/research/market-report.md): конкуренты, клубные камеры, спрос, технологии
- [Заметки исследования](docs/research/notes/)

## Данные

Видео в репо не кладем.
Лежат в приватном датасете Hugging Face: [warleagle/badminton-videos](https://huggingface.co/datasets/warleagle/badminton-videos).
Доступ просить у Виталия, нужен ник на HF.

```bash
hf auth login
hf download warleagle/badminton-videos --repo-type dataset --local-dir data/videos
```

`data/` в `.gitignore`.
