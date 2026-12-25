# LocaForge

Програма для українізації ігор: знаходить текст гри, допомагає його перекласти, ставить переклад у гру й збирає пакет для
гравців. Поставлене можна прибрати.

**[Сторінка проєкту](https://locaforgeua.github.io/)** · **[Завантажити](https://github.com/LocaForgeUA/LocaForge/releases)** ·
**[Повідомити про помилку](https://github.com/LocaForgeUA/LocaForge/issues/new)**

- **Завантажити:** у розділі Releases файл `LocaForge-…-portable.zip`. Розпакуйте й запустіть `LocaForge.exe`. Програма сама
  скаже про нову версію.
- **Повідомити про помилку:** у програмі «Налаштування → Про програму → Повідомити про проблему…». Вона складе zip-файл із
  вашим описом і журналами, без ключів перекладу. Прикладіть його до звернення.
- **Як перекласти гру:** [інструкція «від гри до пакета»](docs/GUIDE.md). Гра, якої LocaForge не знає, —
  [опис гри без коду](docs/GAME-DESCRIPTION.md).

Код тут — по одному коміту на випуск. Програма вільна, GPL-3.0-or-later.

**Рушії:**
- **Unity** — детект (версія, IL2CPP/Mono, Unity Localization / I2 / Addressables), витяг рядків (UnityPy),
  встановлення як рантайм-мод (BepInEx + XUnity.AutoTranslator).
- **Unreal** — детект (pak / IoStore), витяг `.locres` (власний парсер v1/2/3), пересбірка в `_P.pak`.
  Для **зашифрованих** ігор — відновлення **AES-ключа** зі сканування RAM запущеної гри (або зі статичного
  exe), розшифровка pak-індексу, Oodle-декомпресія через oo2core-DLL користувача.

**Переклад:**
- **Google** (безкоштовно) або **локальна нейромережа через Ollama** (офлайн) — керування Ollama прямо з
  застосунку (встановлення, запуск, вибір/завантаження моделей із урахуванням VRAM відеокарти).
- **Глосарій** (аналіз-пас): LLM збирає термінологію — персонажів (з граматичним **родом**), предмети,
  назви — і фіксує їх переклад, щоб рід і терміни були **правильні й однакові всюди**.
- Автопропуск технічних рядків (плейсхолдери, коди `B2F`, `HP`).

## Статус

Рання версія. Що справді перевірено на іграх, а що ні, — на [сторінці проєкту](https://locaforgeua.github.io/#games). Тести:
`npm test`.

## Запуск без команд ⭐

Подвійний клік на **`LocaForge.bat`** (Windows) / **`LocaForge.vbs`** (те саме без консолі) / **`LocaForge.sh`**
(Linux/macOS) — застосунок відкриється **власним вікном** (нативне вікно Tauri; якщо його нема чим зібрати —
Edge/Chrome `--app`), з реальними даними. Bat **сам перевіряє Node** і за потреби ставить його; нативне вікно
перезбирає лише після змін у `gui/src-tauri`. Що робив кожен запуск — у `logs/launcher.log`. `RunDesktop.bat` — режим
розробки нативного вікна. Деталі — [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md).

## Використання (CLI)

```bash
node src/index.mjs "A:\games\steam\steamapps\common\Windblown"
# JSON для подальшої обробки:
node src/index.mjs "<шлях>" --json --out report.json
```

Залежностей нема — чистий Node (>=18).

### Команда для ШІ-агентів

Агент (Claude Code, Codex, Gemini CLI) може довести гру від тексту до встановленого перекладу через LocaForge:
перекладає він, а витяг, перевірки, встановлення з читанням назад і пакет для гравців робить та сама програма.

```bash
node src/index.mjs help                    # усі команди: games · extract · lines · apply · problems · install · package…
node src/index.mjs skill install           # покласти навичку (skill/locaforge) у теку навичок агента
node src/index.mjs mcp config              # те саме для чату (Claude Desktop, Cursor, VS Code): MCP-сервер `mcp`
```

Рядки агента в редакторі — «Машинні»; рядок, який написала чи вичитала людина, агент не змінює. Докладно —
[docs/GUIDE.md](docs/GUIDE.md) §11, код — [src/agent/](src/agent/).

## Архітектура (коротко)

```
src/
├─ index.mjs · analyze.mjs · report.mjs   CLI + оркестрація + звіт
├─ detect/     детектори (engine, unity-localization, unreal-localization, steam, recommend)
├─ unreal/     .pak / .locres / відновлення AES-ключа
├─ translate/  сховище перекладів + Google/Ollama + AI-review + глосарій
└─ server/     інфра serve.mjs (util.mjs)
serve.mjs      локальний HTTP-сервер (/api/*, віддає gui/dist)
gui/           фронтенд — Svelte SPA (+ нативна оболонка src-tauri/)
tools/         Python-екстрактори (UnityPy): extract / diagnose / detect-langs / install
configs/       конфіг-плагіни витягу
```

## Документація

- 🚀 [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) — **запуск на будь-якому ПК** (Win/Linux/macOS)
- 🎨 [docs/GUI-SETUP.md](docs/GUI-SETUP.md) — архітектура та збірка GUI (Svelte SPA + Tauri/`serve.mjs`)
- 🧩 [docs/EXTRACTION-CONFIG.md](docs/EXTRACTION-CONFIG.md) — конфіги витягу тексту (+ Asset Inspector)
- 🔌 [docs/RUNTIME-INSTALL.md](docs/RUNTIME-INSTALL.md) — рантайм-встановлення (BepInEx + XUAT)
- 📐 [docs/DESIGN.md](docs/DESIGN.md) — задум і архітектура

## Філософія

LocaForge **не переписує** те, що вже є — він **оркеструє**: визначає, що це за гра, і робить весь
цикл витяг→переклад→встановлення. Форматні парсери (`.locres`, `.pak`, AES) — власні, zero-dep; важке,
що не можна реалізувати самотужки, делегується: **UnityPy** (Unity assets, read+write), **BepInEx +
XUnity.AutoTranslator** (рантайм-Unity), **oo2core** DLL (Oodle), **Ollama** (локальні LLM).

## Ліцензія

LocaForge — вільна програма: її можна запускати, вивчати, змінювати й поширювати за умовами
[GNU General Public License](LICENSE) версії 3 або (на ваш вибір) будь-якої новішої. Змінену версію теж
поширюють лише відкрито, на тих самих умовах. Програма постачається **без жодних гарантій**.

Copyright © 2026 Mykola. Версії до 0.9.0 включно вийшли під ліцензією MIT. Сторонні частини збірки
(Node.js, шрифти, бібліотеки інтерфейсу й вікна) мають власні ліцензії — збірка кладе їх у
`THIRD-PARTY-NOTICES.txt` (`scripts/notices.mjs`).
