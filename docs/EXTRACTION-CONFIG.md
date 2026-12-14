# Extraction configs

LocaForge extracts text driven by configs. Without a config it runs the auto strategies; with a config it is tuned
precisely to a game.

- Game config: **`configs/plugins/games/<appid>.json`** (if present, it is used automatically on "Start translation";
  resolved by `src/translate/config.mjs`).
- General rules: **`configs/plugins/*.json`**, used when the game has no config of its own. The same schema plus an
  optional `"match": { "system": "i2", "engine": "unity", "backend": "il2cpp" }` (`system` a substring of the
  analysis' localization system, `engine` / `backend` exact; all case-insensitive; a missing field matches anything).
  The first matching file in alphabetical order wins; the extractor ignores `match`. None ship: leave the folder empty
  unless a rule is needed.
- The **⚙** button in the editor: runs the diagnosis → auto-generates a draft config → re-extracts.
- The **🔍 Asset Inspector** button (a separate page): build a config visually — asset inventory, click on sources
  (only adds), custom Python, live preview, save.

## Auto (no config)
**Structure** first: **Unity Localization** (StringTables — an AssetTable holds asset GUIDs, not text, and is skipped),
**I2 Localization** (the old `LanguageSource` and `LanguageSourceAsset` ≥ 2.8), **Dialogue System** (Pixel Crushers; a
`<name> (Auto-Backup)` copy is left out while its database is there), **Pixel Crushers Text Table**, **Fungus** (Say /
Menu commands, characters — lines the game already shows from I2 are not repeated), **TextAsset-CSV** (a TextAsset
whose header names at least two languages in any form — `en`, `en-US`, `en_US`, `English (US)`, `Deutsch`, `Русский`;
a BOM before it is ignored; e.g. Valheim). Then **field text**: every other readable MonoBehaviour is walked and each
string gets its **field path** (`QuestData.objectiveText`); a path whose values read like text is extracted — one group
per class, the path shown as the line's context. Plus a separate **"UI text"** group — the static text of TextMeshPro /
UI.Text / NGUI components. The raw byte scan only sees objects no layout can read: it is the extraction when nothing
structured is found, else the **"Other text (heuristic)"** group (sentences). The languages the game already has
(including `uk`) are returned in `locales`. Every field path with its verdict (`auto` / `candidate` / `included` /
`excluded`), counts and samples is written to the extraction output as `fieldPaths`.

**The source language** is not set by a config. It is the user's pick (the work page's Текст tab), else the server's guess from the
detected languages and Steam's list (`src/server/extract.mjs` `unitySource`, the same for the extraction, ⚙ and the
Inspector's preview). Each reader then takes, of its own languages, the requested one (`en` matches `en-US` and
`English`), else English, else the first that isn't Russian (`tools/raw_lang.py` `pick_language`). A guess
(`--auto-source`) puts English first: detection can miss it, as a video's name did for Moonlighter. **Never Russian:**
no reader takes a Russian column, table or file, nor a base text that reads as Russian (Dialogue System, Text Table,
Yarn Spinner). The output's `source` is the language the readers really read (`sourceGuessed` when it isn't English
and wasn't asked for): a game without English is labelled with what it has, never "en" over German text.

## Config schema
```jsonc
{
  "source": "en",                       // a note (⚙ writes the language it diagnosed with) — NOT read: see "The source language"
  "files": ["resources.assets",         // OPTIONAL: REPLACES the default file set (globs relative to _Data)
            "StreamingAssets/aa/**/*.bundle"],
  "extraFiles": ["StreamingAssets/Data/**/*"],  // ADDITIVE: files the default scan missed (does not replace)
  "looseDirs": ["StreamingAssets/Text"],        // ADDITIVE: folders with loose JSON/CSV loc files
  "loose": true,                        // OPTIONAL (default true): false → do not scan loose JSON/CSV loc files
  "raw": true,                          // OPTIONAL (default true): false → disable the raw scan (both fallback and "Other text")
  "uiText": true,                       // OPTIONAL (default true): false → do not collect the static text of UI components
  "generator": true,                    // OPTIONAL (default true): false → do not generate type trees from the game's code
  "useGenerator": false,                // OPTIONAL: true → each worker builds the types of classes outside the auto set (see Type trees below)
  "fields": true,                       // OPTIONAL (default true): false → no field text (unreadable objects go to the raw scan as before)
  "fieldPaths": {                       // OPTIONAL: override the field-text verdict per path (fnmatch globs, case-sensitive)
    "include": ["CollectibleItem.m_Name", "vgTargetUI.*"],   // extract these paths even if they look like word lists
    "exclude": ["SomeClass.debugNote"]                       // never extract these, even if they read like sentences
  },
  "unityCnKey": "0011..ff",             // OPTIONAL: UnityCN key (32 hex or 16 characters) — the Chinese Unity fork with STANDARD AssetBundle encryption
  "strategies": [                        // one or more (each an object with a "type" — one without is left out, noted
                                         //   in the log; none left → the auto strategies; a config that isn't an object is ignored):
    { "type": "unity-localization" },
    { "type": "i2" },
    { "type": "dialogue-system" },      // Pixel Crushers Dialogue System: lines, menu text, actors, quests
    { "type": "text-table" },           // Pixel Crushers Text Table
    { "type": "fungus" },               // Fungus flowcharts: Say / Menu / SetText commands, characters
    { "type": "yarn-spinner" },         // Yarn Spinner: Localization string tables — line ids as keys, "Name: " → speaker
    { "type": "playmaker" },            // PlayMaker FSMs: actions' string parameters + string variables, as field text
    { "type": "textasset-csv",
      "names": ["localization*"],        // TextAsset name patterns (fnmatch); without them — auto by header (≥ 2 languages)
      "delimiter": ",",                  // optional: without it `,`, then `;` and a tab for a table the comma doesn't read
      "keyCol": 0,                       // default 0 — or, when column 0 names a language, the column named Key / ID / Term
      "sourceHeader": "English",         // OR "sourceCol": <index>; neither → the source language's column (never a
      "sourceCol": null },               //   Context / Notes column; a named file without language headers → column 1).
                                         //   A Russian column is never read, a configured one neither.
    { "type": "textasset-json",
      "names": ["en", "english*"],
      "mode": "flat" },                  // flat: {key:val} | by-lang: {lang:{key:val}}
    { "type": "monobehaviour",           // generic: for custom ScriptableObjects
      "entriesField": "Entries",         // a list field inside the MonoBehaviour
      "keyField": "Key",                 // the key field in an element (supports "a.b")
      "valueField": "Text",              // the value field in an element
      "localeField": "m_LocaleId.m_Code","localeValue": "en",  // optional language filter
      "file": "MyStrings" },
    { "type": "script",                  // custom Python — when no parser fits
      "code": "for o in objects:\n    if o.type.name=='TextAsset':\n        emit(o.read().m_Name, str(o.read().m_Script)[:80])" }
      // snippet API: objects = this file's UnityPy objects; emit(key, text) for each string
  ]
}
```

## Type trees from the game's code (Mono and IL2CPP)
Release builds usually strip type trees, so MonoBehaviour fields are read through **`TypeTreeGenerator`**
(`pip install UnityPy TypeTreeGeneratorAPI`): it builds the types from the game's code — **Mono** from
`Managed/*.dll`, **IL2CPP** from `GameAssembly.dll` + `global-metadata.dat` (through its built-in Cpp2IL; UABEA and
AssetStudio do the same).
- **Every script class the game references** (the MonoScripts in `globalgamemanagers.assets`) plus the known systems —
  automatically: their types are generated once in separate processes (an IL2CPP generator takes ~0.9 GB; a class
  that crashes the generator is skipped) and handed to the workers. Each object is checked against its generated
  layout before it is read (a layout that doesn't fit falls back to the raw scan).
- **Other classes** (e.g. only inside Addressables bundles, for the `monobehaviour` / `script` strategies,
  `"useGenerator": true`) — each worker builds its own.
- **Diagnosis (⚙)** uses the same generated layouts and adds `i2` / `dialogue-system` / `text-table` / `yarn-spinner` /
  `playmaker` to the draft.
- **Limit:** the built-in Cpp2IL cannot read Unity 6000.3+ on IL2CPP yet (e.g. Windblown) — then only what has an
  embedded type tree works (Unity Localization bundles usually do).

## `data.unity3d` (compressed player data)
Some games pack EVERYTHING into one `data.unity3d` file (PEAK, Skul, Sea of Stars, Nine Sols). It is read **in place**:
only the inner files that can hold text (scenes, `sharedassets`, `resources.assets`) are decompressed, one at a time;
textures and audio (`.resS`, `.resource`) are skipped. Nine Sols reads 1.8 of its 28 GB, peak RAM 6.4 GB with 23
workers. Only a bundle that can't be read that way (UnityCN-encrypted) is loaded whole — then when ≈3× its unpacked
size fits in free memory, or when the config names it: `"extraFiles": ["data.unity3d"]`.

## Encrypted text
Unity has **no** single encryption standard (unlike Unreal), so there can be no universal decryptor — every game
encrypts its own way (XOR, AES-CBC, custom). Approaches:

1. **UnityCN** (the Chinese Unity fork) — the only variant with standard AssetBundle encryption. Give the 16-byte key
   via `"unityCnKey"` — UnityPy decrypts the archives automatically (`UnityPy.set_assetbundle_decrypt_key`).
2. **Custom crypto** → find the game's key (Mono: decompile `Assembly-CSharp.dll` in dnSpy; IL2CPP:
   `Il2CppDumper` → `stringliteral.json`, where keys are often in plain text), then **decrypt in a `script`
   strategy** before `emit`. An example XOR decryption of a TextAsset:
   ```jsonc
   { "type": "script", "code":
     "for o in objects:\n    if o.type.name=='TextAsset':\n        d=o.read()\n        raw=bytes(d.m_Script) if not isinstance(d.m_Script,str) else d.m_Script.encode('utf-8','surrogateescape')\n        txt=bytes(b^72 for b in raw).decode('utf-8','replace')  # XOR ^ 72 — replace with the game's algorithm\n        emit(d.m_Name, txt)" }
   ```
   (AES needs `pip install pycryptodome`; XOR — stdlib only.)
3. **Runtime capture** — when the crypto is complex/dynamic: run the game with a text interceptor (XUnity.
   AutoTranslator) that catches the ALREADY decrypted text at render time → a dump file that LocaForge imports as the
   source. This bypasses the crypto completely ("Capture text at runtime" on the game page).

## Limits (honestly)
- Some games load their localization **at runtime** (e.g. Solo Leveling: ARISE's downloaded content) → the strings are
  simply not in the game files offline → take them with **runtime capture** (item 3 above). Before deciding that, check
  `data.unity3d` and type-tree generation: *Nine Sols* and *A Space for the Unbound* turned out to be offline.
- Some DLLs may not load into the generator (e.g. `GoogleSheetsToUnity.dll`).
