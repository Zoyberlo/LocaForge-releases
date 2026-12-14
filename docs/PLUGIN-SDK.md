# Game plugins with code (LocaForge SDK)

A game LocaForge doesn't know — its own engine, a binary file, an INI with structs, UTF-16, an archive — can be
translated with LocaForge once a **game plugin** teaches it two things: where the game's text is (**read**) and how the
files of a translated language look (**write**). Everything else is LocaForge's: the extraction into the editor with all
its tools, the install with a backup of every file it replaces, the read-back of every line, the one-click check on the
real game, the player package, and the removal that puts the game back byte for byte.

When the text sits in plain `KEY=value` files or one JSON with the languages in columns, you don't need code: a
[game description](GAME-DESCRIPTION.md) is safer to pass around. The code: [`src/described/`](../src/described/).
A working example: [`examples/game-borderlands-2/`](../examples/game-borderlands-2/) (Unreal Engine 3 and its DLCs — each DLC read and written as its own unit: its `.int` files, and a reader of
its `.upk` packages for the English the game keeps only there — a plugin can be several modules).

## Start in five minutes

1. **Settings → Plugins → + New plugin → "For a game (with code)"**, an id (`game-mygame` — letters, digits, `-` and `_`,
   starting with a letter or a digit, at most 64) and a name. LocaForge creates `plugins/game-mygame/` with a working
   template (`index.mjs`, `manifest.json`).
2. Edit `index.mjs` for your game (below), then **Reload** — no restart needed. (Reload loads `index.mjs` and every
   module it imports from your folder anew; LocaForge's own modules stay the ones the app runs. On a Node older than
   22.15 only `index.mjs` is reloaded.) **Log** shows what your plugin said (`host.log`) and why it didn't load.
3. **Enable…** the plugin (it asks for your consent like any plugin). The game now opens as supported: **Find the text**.
4. On the game page's **Text** tab: **Check the plugin** — a pseudo-translation goes into the real game, is read back line
   by line, comes out, and the game's files are compared with what they were. Tick "leave it in" to look at it in the game:
   which text your plugin reached, whether the font has ї є ґ, whether the lines fit.
5. Hand it over: **Save as .lfplugin** (or `node scripts/pack-plugin.mjs <folder>`). The translator drops the file onto
   the LocaForge window and approves it.

## The game

```js
export function register(host) {
  host.registerGame({
    name: "My Game",
    engine: "Homebrew",                       // shown instead of "plugin:<id>"
    match: { files: ["Game.exe", "Data/Text/en.lng"], steam: [123450] },   // every file must exist
    source: "en",                             // the game's own code of the language to translate from
    languages: { en: "en", de: "de", jp: "ja" },   // the game's codes → ISO codes
    slots: ["jp", "de"],                      // over which languages a translation may go; the first is the default
    builds: ["9218157"],                      // optional: the Steam builds you checked it on (another one warns)
    blocks: { "UI": "interface" },            // optional: a group → block of the text (roadmap B10)
    read(root, lang, io) { /* → lines */ },
    write(root, lang, texts, io) { /* → files */ },
    files(root, lang, io) { /* optional → paths a write may change */ },
  });
}
```

**Never Russian:** a Russian source is refused and a Russian slot is dropped, whatever the plugin says — LocaForge doesn't
translate from Russian or into it, nor in its place.

### read(root, lang, io) → `[{ group, key, text, note? }]`

The game's text in one of its languages. `group` is where a line lives (usually a file), `key` what the game calls it —
the pair must be **the same in every language** (a slot's line must match the source's by group and key; repeated keys
can carry `#2`, `#3`). `text` is what the player sees, line breaks as real `\n`. `note` is shown to the translator.
Return `[]` for a language the game doesn't have.

### write(root, lang, texts, io) → `[{ path, data }]`

The files that make `lang` hold `texts`. `texts` is a `Map` from `group + "\u0000" + key` to the text, for **every line
of the source that has text** — the translation, or the source text where there is none yet (the player sees English
rather than the slot's old language). Return each file's whole new content: `path` relative to the game folder, `data`
a Buffer (or a string, written as UTF-8). **Don't write anything yourself** — LocaForge backs up every file you return,
writes it, and takes it all out again on removal. Files you don't return stay as they are; to blank one, return it empty.

**The read-back rule:** after your `write(lang, texts)`, your `read(lang)` must return exactly `texts`. That is how
LocaForge knows the game will show what the translator wrote; one line that reads back differently takes the install out
again. Keep a line nobody translated byte for byte as the game had it (decode and encode the game's escapes so that they
round-trip — the Borderlands 2 plugin keeps any backslash it doesn't know).

### files(root, lang, io) → `[path]` (optional)

The files a write into `lang` may change — the check hashes them before and after. Without it LocaForge does a dry write
and takes the files it returns.

### io — the game folder, inside it only

| | |
|---|---|
| `io.root` | the game folder |
| `io.text(rel)` | the file as text — a BOM decides UTF-8 / UTF-16 LE / BE, none → UTF-8; `null` when missing |
| `io.read(rel)` | the file's bytes (Buffer) or `null` |
| `io.list(relDir)` | `[{ name, dir }]` |
| `io.exists(rel)`, `io.path(rel)` | |
| `io.encode(text, "utf8" \| "utf16le" \| "utf16be", { bom })` | bytes for `write` |

A path outside the game folder throws. `read` and `write` are synchronous (a big file fits in a Buffer). For random access
into files too big to read whole (game archives), open them yourself with `node:fs` at `io.path(rel)` — only to read —
and declare `"filesystem"` among the manifest's `capabilities`; cache what is slow to find in a module variable (the
Borderlands 2 plugin keeps the packages' English per game folder and package folders until a package changes).

## Versions and safety

- The manifest's `version`: a new version asks the translator's consent again before it runs. So does a `.lfplugin`
  whose files differ from the ones the translator approved, even under the same version — the consent covers the files.
  (Your own edits in `plugins/<id>/` and **Reload** don't ask: that is your machine.)
- A plugin runs with the rights of LocaForge (the consent says "runs code, file access") — pass it only to people who
  trust you. The SDK's path is the safe one: `io` stays in the game folder, the core does every write.
- What the consent lists comes from the plugin itself: `main` means code and file access whatever the manifest's
  `capabilities` say — they can add to the list (`"network"` when your code goes online), never take from it. `main` must
  be a file inside the plugin's folder.
- A `.lfplugin` holds at most 2 000 files and 200 MB unpacked; a file with a `:` in its name, or the same file twice, is
  refused.
- `builds`: when the player's Steam build is not one you listed, the game page asks to run the check before installing.

## The player package

LocaForge packs the files your `write` returns for the chosen slot into the player package; its installer backs up what
they replace and removes them byte for byte, without LocaForge. (A game whose text sits in one huge binary file will get
a delta in the package — roadmap D2, planned for the first such game.)
