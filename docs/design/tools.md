# Как работаем над дизайном Потока

## На новой машине

Нужны Python 3.12, Node.js 22, npm и Codex со штатным `skill-installer`. Запускай из корня проекта.

```sh
python tools/design/setup.py check
# Если чего-то не хватает
python tools/design/setup.py install
python tools/design/setup.py check
```

[Установщик](../../tools/design/setup.py) берет версии скиллов из конкретных коммитов и ставит недостающие в `.agents/skills`. Для каталога есть [свой lock-файл](../../tools/design/package-lock.json). В `.codex/config.toml` проекта добавляются только недостающие серверы. Уже настроенные подключения и профиль пользователя остаются как есть. Если скилл или сервер отключен владельцем, выясни причину. Не обходи ограничение.

Для [проектных MCP](https://developers.openai.com/codex/mcp/) нужен доверенный проект. После установки открой новую сессию Codex в этом клоне. Проверь [восемь скиллов](https://developers.openai.com/codex/skills/) и сделай запросы ниже. `check` проверяет файлы и настройки без сети. При отсутствии `skill-installer` возьми те же папки из коммитов `SOURCES` в установщике вместе с лицензиями.

| Подключение | Что проверить |
| --- | --- |
| [motion](https://motion.dev/ai-kit) | Открой `motion://skills` и найди `useScroll` через `search-motion-docs` для React. |
| [motion-lab](https://motionlab.one/concepts/lab/) | Найди `Tolvo` через `search_templates` и открой сцену. Используй доступные материалы в рамках лицензии. |
| [motion-catalog](https://ui.shadcn.com/docs/mcp) | В `get_project_registries` должны быть все восемь [каталогов](../../tools/design/components.json). Через `search_items_in_registries` найди `ScrollFloat` в `@react-bits`. Если виден только `@shadcn`, проверь `cwd` сервера. Там должен лежать `components.json`. |
| [21st.dev](https://21st.dev/) | Используй подключение клиента. Проверь `find` по запросу `Scroll-Linked Video Scrubber`. Если его нет, установщик подключит `https://21st.dev/api/mcp` при наличии `API_KEY_21ST` в окружении. Без ключа пользуйся сайтом. |

В старых каталогах Bklit UI идет через перенаправление с `ui.bklit.com`. Если запрос зависает, используй [прямой адрес каталога](https://bklit.com/r/registry.json). В новых установках уже указан основной домен.

## Что брать в работу

| Задача | Скиллы и примеры |
| --- | --- |
| Провести камеру от волана к корту | [GSAP](https://github.com/greensock/gsap-skills) и [ScrollTrigger](https://gsap.com/docs/v3/Plugins/ScrollTrigger/). Открой `gsap-core`, `gsap-timeline` и `gsap-scrolltrigger`. В [Tolvo](https://motionlab.one/demos/tolvo-ebikes/) посмотри, как предмет остается в кадре при смене ракурса. На Codrops есть [путь камеры из Blender в Three.js](https://tympanus.net/codrops/2026/07/07/building-a-scroll-driven-3d-gallery-using-a-blender-camera-path-with-three-js-and-gsap/) и [разбор Podium](https://tympanus.net/codrops/2026/06/23/podium-building-a-website-where-running-becomes-storytelling/). |
| Встроить сцену в React | `gsap-react` для жизненного цикла, `gsap-plugins` для подключения плагинов, `gsap-performance` для плавности. На главной уже есть [управление камерой](../../web/src/components/cover/travel.ts) и [WebGL 2](../../web/src/components/cover/projector.ts). У одного движения должен быть один источник времени. |
| Переключить розыгрыш, открыть совет, изменить размер панели | [Motion](https://motion.dev/) и скилл [motion](https://github.com/motiondivision/ai-kit) для физики и анимации раскладки. [Transitions.dev](https://transitions.dev/skill.html) и [transitions-dev](https://github.com/jakubantalik/transitions.dev) для коротких CSS-переходов. Проверь, что фокус и позиция видео сохраняются. |
| Выбрать компонент | [21st.dev](https://21st.dev/), [Magic UI](https://magicui.design/) `@magicui`, [React Bits](https://reactbits.dev/) `@react-bits`. Для элементов управления есть [Kokonut UI](https://kokonutui.com/) `@kokonutui`, [beUI](https://beui.dev/) `@beui`, [Kobra](https://kobra.systems/) `@kobra` и [UIArc](https://uiarc.dev/) `@uiarc`. Для графиков смотри [Bklit UI](https://bklit.com/docs/installation) `@bklit` и [EvilCharts](https://evilcharts.com/) `@evilcharts`. |

Для поиска вариантов есть [MotionSites](https://www.motionsites.ai/) (MCP требует входа), [HorizonX](https://horizonx.so/), [Libraries.dev](https://libraries.dev/), [Bencho](https://bencho.dev/) и [BoardUI](https://boardui.com/). [Lenis](https://lenis.dev/) и [Anime.js](https://animejs.com/) рассматривай под конкретную задачу. Для композиции используй [AI for UI](https://aiforui.dev/skills), для русских текстов [humanizer-ru](https://github.com/ilyautov/humanizer-ru).

В [клиенте](../../web/package.json) уже есть Three.js и Motion. Установка скиллов не добавляет GSAP и другие библиотеки в приложение. Перед переносом кода проверь лицензию, вес и поведение без анимации. Авторство укажи в [списке источников](../../web/public/third-party.txt). Не загружай записи пользователей в сторонние сервисы и не подключай платные функции без согласования.

Исходные видео про [компоненты](https://www.instagram.com/reel/DhI2acER___/), [3D-сцены](https://www.instagram.com/reel/DhIsJrYynsZ/) и [движение](https://www.instagram.com/reel/DhIfwZ1h02o/).
