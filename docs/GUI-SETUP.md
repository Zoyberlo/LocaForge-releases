# GUI — архітектура та збірка

Графічний інтерфейс — це **Vite + Svelte SPA** поверх локального HTTP-сервера `serve.mjs`.
Нативне вікно (Tauri) або запасне Edge/Chrome `--app` вікно просто **запускає `serve.mjs`** і
відкриває адресу, яку оголосив сервер (`LF_PORT=…`; зазвичай `http://127.0.0.1:8731`). **Ніякого Tauri-IPC / сайдкара** — сторінка ходить звичайним HTTP.

```
[Vite + Svelte SPA: gui/  →  build → gui/dist ]
        ▲  fetch('/api/*')  (звичайний HTTP)
        │
[ serve.mjs : локальний HTTP-сервер (8731 або запасний порт) ]  →  src/analyze.mjs, src/detect/*, tools/*.py, src/translate/*
        ▲  spawn → прочитати LF_PORT=… зі stdout → завантажити http://127.0.0.1:<порт>
        │
[ Нативне вікно Tauri (WebView2)  АБО  Edge/Chrome --app ]
```

> Старий stdio JSON-RPC **сайдкар прибрано** (перенесено в gitignored `_legacy/`). `window.__TAURI__`
> у коді використовується лише щоб пропустити heartbeat — даних через нього не ходить (`withGlobalTauri:false`).

## Передумови

- **Node.js** ≥ 18 — обов'язково (сервер + збірка фронтенду).
- **Python 3 + UnityPy** — лише для Unity-ігор (`tools/*.py`). Ставити не треба: коли Unity-гра його попросить, програма
  сама запропонує встановити його одним кліком у `tools/python` (≈60 МБ). Підійде й власний Python, якщо в ньому є UnityPy.
- **Rust (rustup) + VS Build Tools (C++) + WebView2** — **лише** для нативного вікна Tauri.
  Без Rust усе працює через запасне Edge/Chrome `--app` вікно.

## Запуск — 3 способи

**1. Найпростіше (нативне вікно):** подвійний клік на **`LocaForge.bat`** (→ `scripts/launcher.ps1`).
Лаунчер сам: підбирає Node (бандл → системний → winget) і Python з UnityPy, якщо він уже є, і якщо є Rust — **один раз збирає**
нативний `.exe` і запускає його; якщо Rust нема — відкриває Edge/Chrome `--app` вікно. Закрити вікно = зупинити сервер.
**`LocaForge.vbs`** — те саме без вікна-консолі (встановлення, перезбирання чи помилку показує у звичайному вікні).
Що робив кожен запуск, з виводом перезбирання вікна, — у `logs/launcher.log`.

**2. Розробка (HMR):** два процеси —
```bash
node serve.mjs                     # API на 8731 (або запасному порту — див. вивід)
npm --prefix gui run dev           # Vite на :5173, проксує /api на запущений сервер (LOCAFORGE_PORT, інакше logs/server.json)
```
Відкрий `http://127.0.0.1:5173`. Правки у `gui/src/*` застосовуються миттєво.

**3. Продакшн-збірка фронтенду:**
```bash
npm --prefix gui run build         # → gui/dist  (serve.mjs віддає саме його)
```
> ⚠️ `serve.mjs` віддає `gui/dist`, якщо він є. **Збирай перед запуском** — інакше побачиш стару збірку.
> `scripts/build.ps1` робить цю збірку автоматично під час пакування.

## Нативний застосунок (Tauri)

`gui/src-tauri/` — це Rust-оболонка (Tauri v2). `src/main.rs` **запускає `serve.mjs`** (через
`LOCAFORGE_NODE` / `LOCAFORGE_APP_DIR`), читає зі stdout рядок `LF_PORT=<порт>` і показує WebView2-вікно на цьому порту. Порт не фіксований: якщо Windows зарезервувала 8731 (Hyper-V/WSL/Docker), сервер сам бере запасний і запам’ятовує його в `logs/server.json`.
Вбудованого фронтенду в exe нема — усе віддає `serve.mjs`.

Зібрати `.exe`:
```bash
powershell -ExecutionPolicy Bypass -File scripts/build.ps1   # → dist/LocaForge/LocaForge.exe (+ портативний zip)
```
Гарячий перезапуск під час розробки оболонки: **`RunDesktop.bat`** (потребує `cargo` + tauri-cli).
Перша Rust-збірка компілює багато крейтів (~хвилина+); далі — кешовано.

## Часті проблеми

- **Бачу стару верстку** — не зібрано фронтенд: `npm --prefix gui run build` (або запускай через режим розробки).
- **`node` не знайдено** — постав Node і перевір PATH.
- **Нативне вікно не збирається** — нема Rust / VS C++ tools / WebView2 → використай запасний Edge/Chrome
  режим (просто `LocaForge.bat` без Rust) або `LocaForge.bat`/`.vbs`.
- **Витяг тексту Unity-гри не працює** — нема Python з UnityPy: натисніть «Встановити Python» у вікні, яке з'явиться,
  або в «Налаштування → Про програму». Детекція й інтерфейс працюють і без нього.
