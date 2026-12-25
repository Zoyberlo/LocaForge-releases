# Describing a game for LocaForge (no code)

A game LocaForge doesn't know can still be translated with it when its text lives in plain files. A **game
description** is a plugin with no code: a JSON file that says how to recognise the game, where its text is, how to read
it, and over which of the game's own languages a translation can go. LocaForge does the rest — extraction, the editor
with all its tools, installing (reversibly), the player package — and checks the description on the real game with
one click. Nothing in a description runs: it is safe to pass around.

A format a description can't express (binary, structs, UTF-16, an archive) needs a plugin with code: [PLUGIN-SDK.md](PLUGIN-SDK.md).

The code: [`src/described/`](../src/described/). Three working examples:
[`examples/game-pathway/`](../examples/game-pathway/) (a new language, bitmap fonts, the game's own marks),
[`examples/game-morbid/`](../examples/game-morbid/) and
[`examples/game-sword-of-the-necromancer/`](../examples/game-sword-of-the-necromancer/).

## The plugin

A folder in `plugins/` (the app's Settings → Plugins → "Open the plugins folder"), named like the plugin's `id`:

```
plugins/game-morbid/
  manifest.json   { "id": "game-morbid", "name": "…", "version": "1.0.0", "apiVersion": 1, "author": "…",
                    "description": "…", "contributes": { "game": "game.json" } }
  game.json       the description
```

The `id`: letters, digits, `-` and `_`, starting with a letter or a digit (at most 64). Enable it in Settings → Plugins.
The consent dialog says it has no code; a new version asks again, and so does a `.lfplugin` with other files under the
same version. A broken description shows its errors in the plugin list.

## The description

```json
{
  "format": "locaforge-game",
  "version": 1,
  "name": "Sword of the Necromancer",
  "engine": "GameMaker",
  "match": { "steam": [1243890], "files": ["SOTN.exe", "Texts/gametexts_eng.txt"] },
  "source": "eng",
  "languages": { "eng": "en", "esp": "es", "lat": "es-419", "fra": "fr", "ger": "de", "ita": "it", "jap": "ja", "cat": "ca", "eus": "eu", "gal": "gl" },
  "slots": ["gal", "eus", "cat", "lat", "ita", "fra", "ger", "esp", "jap"],
  "text": [
    { "files": "Texts/gametexts_{lang}.txt", "format": "keyvalue", "separator": "=", "comment": "#", "newline": "#" },
    { "files": "Texts/ScriptTexts/{lang}/*_{lang}.txt", "format": "keyvalue", "separator": "=", "comment": "#", "newline": "#" }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `format`, `version` | Always `"locaforge-game"`, `1`. |
| `name` | The game, as the interface shows it. |
| `engine` | Optional: the game's engine, shown in the library instead of the plugin's internal name. |
| `match.files` | Paths (relative to the game folder) that must all exist for a folder to be this game. Pick files no other game has: the exe and a text file. They also identify the game for the player package's installer. |
| `match.steam` | Optional, informational: the Steam appids the description was made for. |
| `source` | The game's own code of the language to translate from (usually English). Never Russian — LocaForge doesn't translate from Russian, and such a description is refused. |
| `languages` | Every language the game has: its own code → the ISO code (`"lat": "es-419"`). The interface names languages by the ISO code. |
| `slots` | Optional: the languages a translation may replace, best first — the first is the default. Without it, every language but the source. Put first a language whose font has every Ukrainian letter (the plugin check lists the game folder's fonts) and that few players use. Russian is never a slot: a translation never goes in its place, so LocaForge leaves it out even when listed. |
| `text` | Where the text is — one entry per kind of file (below). |
| `blocks` | Optional: which block of the text each group holds — `{ "Weapons": "items", "BATCH2": "ui" }`. The editor's block filter and the progress per block start from it, and it says more than the group's name or the line's speaker; the translator can still change any line, group or every table named like one, and their choice wins over it. Blocks: `ui`, `dialogue`, `items`, `quests`, `tutorial`, `names`, `other`. Without it, LocaForge reads the group names itself and guesses the rest. |
| `markup` | Optional: the game's own marks inside a line, `["[*]"]`. See [The game's own marks](#the-games-own-marks). |
| `fonts` | Optional: the game's bitmap fonts, which get the Ukrainian letters they lack. See [Bitmap fonts](#bitmap-fonts). |
| `newLanguage` | Optional: the game takes a language of its own — the translation adds files and replaces none. See [A new language](#a-new-language). |
| `builds` | Optional: the Steam builds you checked the description on — their ids, digits only: `["9218157"]` (the `buildid` in the game's `steamapps/appmanifest_<appid>.acf`). When the translator's game is another build, the game page warns on the plugin check and on the Install tab: run the check before installing — an update may have moved or changed the files. Without it, no warning. |

Every path stays inside the game folder (no `..`, no drive letters). In `files`, `{lang}` is a language's code and `*`
any part of a name; every part of a path is matched without regard to case, but write the names as the game has them.

### `"format": "keyvalue"` — `KEY=value`, one file per language

| Field | Default | Meaning |
|-------|---------|---------|
| `files` | — | The pattern; must contain `{lang}`. |
| `separator` | `=` | Between the key and the value (the first one on the line). |
| `comment` | `#` | A line starting with it (after spaces) is a comment; a list is allowed: `["#", ";"]`. |
| `newline` | `\n` | What a line break inside a value is in this game. A line break the translator types becomes it. |

A file is written back with only the values changed: comments, blank lines, a BOM, CRLF and the spacing around the
separator stay. A repeated key keeps its first value. A slot's file the game lacks starts as a copy of the source's.

### `"format": "json"` — one JSON, the languages in columns

Morbid: The Seven Acolytes keeps `{ "category": { "key": [category, key, en, en, fr, de, es, ru, …, note] } }`:

```json
{ "files": "morbid_localisation.txt", "format": "json", "entries": "*.*", "groupBy": 1,
  "columns": { "en": [3, 10, 17], "fr": [4, 11, 18], "ru": [7, 14, 21], "ko": [24, 25, 26] }, "note": 33 }
```

| Field | Meaning |
|-------|---------|
| `entries` | Which values are the lines (arrays): a path of keys separated by dots, `*` = any key or index. `"*.*"` = every value two levels down. |
| `groupBy` | How many parts of a line's path make its group (the editor's file list); the rest is its key. |
| `columns` | Each language's column in the array. A list = the same text in several columns: the first is read, all are written. The source's column is required. |
| `note` | Optional: the column with the developer's note — shown beside the line and given to the local model as context. |

Only the changed strings are replaced in the original text: formatting, key order and a trailing NUL (GameMaker)
stay. A file of several JSONs or a JSON with comments is not supported yet.

### `"format": "json"` with `key` and `value` — JSON, a file per language

Pathway keeps `i18n/en-US/GameUI.json`: `{ "id": "GameUI", "rows": [ { "id": "cursor.interact", "text": "Interact" }, … ] }`:

```json
{ "files": "i18n/{lang}/*.json", "format": "json", "entries": "rows.*", "key": "id", "value": "text" }
```

| Field | Meaning |
|-------|---------|
| `files` | The pattern; must contain `{lang}`. A file with no such entries (Pathway's `_config.json`) gives no lines and is never written. |
| `entries` | Which values are the lines (objects): a path as above. |
| `key` | The entry's field that names the line. A repeated name gets `#2`, `#3`…; an entry without one is not a line. |
| `value` | The entry's field with the text. An entry whose text isn't a string is not a line. |
| `note` | Optional: the entry's field with the developer's note. |

Each file is a group. A language's file is written as **the source's file with its texts replaced**, so lines the
language lacked appear — and anything else in the file (a header naming the language) is the source's. `columns` and
`groupBy` don't go with this form.

## A new language

Some games list every language they find files for. Then the translation needs no slot:

```json
"newLanguage": { "code": "uk-UA", "iso": "uk",
  "files": [ { "path": "i18n/{lang}/_config.json",
               "json": { "code": "uk-UA", "systemCode": "uk", "asianLanguage": false, "label": "Українська" } } ] }
```

| Field | Meaning |
|-------|---------|
| `code` | The new language's own code — it stands for `{lang}` in the paths. Not one of `languages`. |
| `iso` | Its ISO code. Never Russian, and not a language the game has already (that one is a slot). |
| `files` | Optional: what the game wants beside the text, each with `path` (`{lang}` = the code) and either `json` (a value) or `text` (a string). |

- Every `text` entry must have a file per language: a new one can't be added to `columns`.
- It is the first choice on the Game tab and in the check; the game's languages stay below it as slots. A game with no
  other language needs no slots at all.
- If the game already has files of that language that LocaForge didn't add (an official translation, one from the
  Workshop), it is not offered, an install is refused, and the game counts as having Ukrainian.
- Whether the game's menu really lists it only the game shows: use "Leave the pseudo-translation in the game".

## The game's own marks

LocaForge knows the usual marks: `{0}`, `%s`, `<b>`, `[color=red]`, `[player]`… A game may have others — Pathway writes
`[0]`, `[!0]`, `[img:codex_bleed]` — and in other games such brackets are text. So the description says it:

```json
"markup": ["[*]"]
```

Each pattern is written as the mark is, with `*` for one or more characters that are neither a space nor a bracket. Both
ends are signs, never letters or digits; at most 20 patterns, three `*` in each. `"[*]"` = everything in square brackets.

In this game only, a lost or changed mark is then a **Tags** error, machine translation leaves the marks alone, and the
editor shows them and offers a button for each. After adding `markup` to a description, find the text again.

## Bitmap fonts

A bitmap font holds its letters as pictures. A game with Russian in such a font usually lacks **Ґ Є І Ї** and « » „ “ ’ –.
LocaForge can add them when the game takes a loose file from its folder before the one in its archive:

```json
"fonts": {
  "format": "bmfont",
  "archive": "pathway-base.jar",
  "files": ["base/ui/pathwayFont*.fnt", "base/ui/pixelmix-8px.fnt"],
  "atlas": "base/ui/gameui.atlas",
  "with": ["base/ui/gameui.json"]
}
```

| Field | Meaning |
|-------|---------|
| `format` | `"bmfont"`: AngelCode's text `.fnt`, as libGDX and many engines read it. A binary or XML one is not read yet. |
| `archive` | The game's zip archive (`.jar`, `.zip`) with the fonts. |
| `files` | The `.fnt` files in it; `*` = any part of a name. List every font the game loads from the same place, also those that need no letters: they go beside the others. |
| `atlas` | Optional: the libGDX atlas in which each font's picture is a region named like its file. Without it: the picture the `.fnt` names, beside it. |
| `with` | Optional: what must lie beside them for the game to look there, copied as it is (Pathway's skin). |

The letters come from the font's own: і І ї Ї from the Latin ones, є Є from э Э mirrored, ’ – … „ “ from ' — . "; the upturn of
ґ Ґ and the corners of « » are drawn as thick as the font's own bars. They go into free, clear room of the picture (8-bit
RGBA PNG). A font without Cyrillic is left alone. The copies are added with the translation and leave with it; the Game tab
shows each font with its new letters before the install, and a font can be unticked. **A player package doesn't have
them yet** and says so.

Whether the game prefers the loose files only the game shows: use "Leave the pseudo-translation in the game".

## What LocaForge does with it

- **Library:** the game appears with the description's `engine`.
- **Text:** "Find text in game" reads the source language; an empty line is left out.
- **Install:** the translation is written over the chosen slot, or added as the new language. A line without a translation gets the source text (the
  player sees English, not the slot's old language). Every replaced file is backed up first; after writing, the slot
  is read back the way the game reads it, and one wrong line undoes the install. "Restore the original" puts the
  game's files back byte for byte. In the game, the player picks the slot's language.
- **Player package:** the slot's files laid out like the game folder; the package's installer backs up what they
  replace. Its README tells the player which language to pick. For a new language the package only adds files.

## The one-click check

The game page → **Text** → **Check the plugin**. On the real game, in the slot you pick: the game's files are where
the description says → the text is found → no translation is installed → the files a translation can change are noted
→ a **pseudo-translation** goes in, with the letters for the bitmap fonts (each line framed by Ukrainian letters and a third longer: `ЇHello there ґєїЄ`;
numbers and identifiers untouched) → it is read back line for line → it is taken out → the game's files are byte for
byte as before. Each step shows ✓ or ✗; a failure puts the game back first.

**"Leave the pseudo-translation in the game"** keeps it installed so you can look at the game: pick the slot's language
in its settings — Ukrainian letters that show as boxes mean the font lacks them, a line cut off means it is too long
for its box. Take it out on the Text or the Install tab.

The check also lists the fonts lying in the game folder (`.ttf`, `.otf`) and the Ukrainian letters each lacks. Fonts
packed inside the game's data (GameMaker's `data.win`) can't be seen — only the game shows them.

## Limits (for now)

- Two formats: `keyvalue` and `json` (two forms). RPG Maker, Ren'Py, CSV, XML and others come when a game needs them.
- A new language only where the game finds it by its files; a list fixed in the game's code still needs a slot.
- Marks that are single signs or stand at a line's start (Sword of the Necromancer's `[Tama]|` speaker prefix and `#`
  pauses) are the translator's to keep: `markup` can't say them.
- Fonts inside the game's data can't be checked or replaced, except bitmap fonts in a zip archive (`fonts`).
