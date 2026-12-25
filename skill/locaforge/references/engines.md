# What an install does, by engine — and how the person sees it in the game

LocaForge installs only what it can take out again, and reads the written files back before it says "installed".
`uninstall` restores the game exactly. Always tell the person which of these applies.

| Engine (`analyze` → `engine.name`) | What `install` writes | How to see it in the game |
|---|---|---|
| **Unity** | A translation layer beside the game: BepInEx + XUnity.AutoTranslator with the project's lines (downloaded on first use). The game's own files are not changed. A game that ships its own MonoMod (Haste) also gets BepInEx's libraries loaded first (Doorstop's search path in `doorstop_config.ini`) — its Steam Workshop mods may not work while the translation is in: say so. Needs Python once | Just start the game. The first start is slower (minutes for an IL2CPP game) |
| **Unreal** | One extra archive in the game's `Paks` folder (`…_LocaForge_P.pak`). `--slot uk` (the default) adds Ukrainian as a culture; `--slot <code>` puts the translation in place of that language | With a slot: choose that language in the game's settings. With `uk`: the game must offer a language it finds — if Ukrainian doesn't appear in its menu, install into a slot instead |
| **Godot** | The translation in place of one of the game's languages inside its `.pck` (a slot is required). The original bytes are kept for `uninstall` | Choose the slot's language in the game's settings |
| **A game with a LocaForge plugin** (`plugin:<id>`) | The plugin's files in place of one of the game's languages (a slot is required), each replaced file backed up | Choose the slot's language in the game's settings |

## Unity: the separate locale

By default a Unity install puts the translation over the game's English. `--separate-locale` (`install`, `package`)
adds LocaForge's own small BepInEx plugin, built on this PC for this copy of the game: the game's own language menu
gets a separate «Українська» and English stays English; left Alt+L switches between Ukrainian and the language before it
(never back to Russian: English then; the right Alt is AltGr = Ctrl+Alt on Windows);
where the menu has a fixed list, the plugin turns Ukrainian on itself. Mono games that use Unity Localization, I2
Localization, Dialogue System or Team Cherry's localization (Hollow Knight: Silksong) can have it, and IL2CPP games only with Unity Localization so far. `locaforge slots
<game>` says `separateLocale.eligible`, or the `reason` it can't:
- `il2cpp`: an IL2CPP game whose system has no adapter yet;
- `has-target`: the game ships Ukrainian;
- `re-extract`: run `extract --fresh`;
- `no-lines`, and others.

`separateLocale.package.eligible` answers the same for a player package (`package --separate-locale`). A package brings
its own BepInEx 5, so a refusal for this PC's game alone (`bepinex6`: another mod's BepInEx 6 here) can still be a yes
there.

**It is new and checked in four games so far** (Haste and Hollow Knight: Silksong: Mono; Morbid Metal and Windblown:
IL2CPP). Offer it only when the person wants Ukrainian as its own menu item, say it is new, and leave the default otherwise.
Where `separateLocale.required` is true (Team Cherry's games: XUnity doesn't see their text), it is the game's only route:
`install` and `package` take it whether `--separate-locale` is given or not, and refuse with its `reason` when it can't be had.

### The look in the game

Where `separateLocale.look` is true (Team Cherry's games so far), the plugin sizes the Ukrainian texts by the project's
settings, and reads them again while the game runs:

- **The scale** (`--set scale=0.9`, 0.5–1.5): every Ukrainian text at that share of its own size.
- **The fit** (`--fit on|off`, `--min 0.6`): a text that runs past the screen gets smaller, down to `min` of its own size
  (on by default, 0.55).
- **The letters' weight** (`--weight 0.2`, -0.5–0.5, 0 = as the game draws them): thicker Ukrainian letters above 0,
  thinner below. For when the person says the Ukrainian letters look thinner than the English ones (Silksong's body
  text: about 0.2); it changes only how thick the letters are, never their size.
- **One text's own size** (`--override "<group>|<key>=0.8"` by its line, or `--override "<object path>=0.8"` by its
  place in the game; `,wrap` / `,nowrap` after the number turns its line wrap on or off). It replaces the scale for that
  text. `--remove "<group>|<key>"` takes one away.

`locaforge look <game>` shows them, and `game.live` says whether the installed game takes a change now (`no-look` = an
install from before the look: install again). `locaforge overflows <game>` = the texts that ran past the screen in the
game's last run: `path`, `group` / `key` (when the plugin knows the line), `text`, `size` (its own), `base` (the look's
size for it), `need` (the size it fits at), `floored` (still too wide at the fit's minimum), `fix` (the override that
makes it fit). Show the person the list, set what they agree to, and ask them to look again in the game. A line too
long to fit even so is a translation to shorten — offer a shorter wording.

## Slots

A slot is one of the game's own languages. The translation takes its place; that language is unavailable until
`uninstall`. Pick, with the person, a language they don't need — never the language the text is translated from, and
never Russian (the command refuses). `locaforge slots <game>` lists the choices.

Some games can take Ukrainian as a language of its own: `slots` then answers `newLanguage` with its code, and `install`
uses it when no `--slot` is given. It only adds files and replaces no language; the person picks «Українська» in the
game's language menu.

`locaforge fonts` may answer `adds`: letters `install` puts into the game's bitmap fonts beside the translation. A package
doesn't have them yet (`warnings: ["bitmapFonts"]` in its answer): tell the person before they give it to players.

## What LocaForge cannot reach

- **Text in pictures** (logos, signs, buttons drawn as images) and voice. They stay as they are.
- **Text the game builds while running** or downloads from a server: `extract` finds nothing or little.
- **Fonts without Ukrainian letters.** The lines are installed, but ї, є, ґ, і may show as boxes or in another font.
  `locaforge fonts <game>` says which fonts lack which of the translation's characters (`--text "…"` checks a text of
  yours); `install --pseudo` shows it in the game before any translating. Unreal: the fonts an install replaces with
  Noto Sans are `replaced` (choose with `install --font <path>`, none with `--no-fonts`), and the person's own
  file can stand in for any of them (`ownfont`); Unity and Godot: listed only —
  a missing letter comes from a fallback font (Unity: XUnity's or the separate locale's own letters; Godot: Windows').
  A Unity TextMesh Pro font with a fixed atlas draws only the letters baked into it, even when its font file has more.
  LocaForge's window shows the same on the work page's Game tab, with a sample drawn in each font.
- **Sentences the game glues together in code.** The word order stays the game's.

## Steam and updates

Steam's "verify integrity of game files" removes a Godot or plugin-game install (it changes the game's own files); a
Unity or Unreal install only adds files and stays. After a game update the installed translation may be gone or out of
date: `status` shows `gameUpdated`, then `extract --fresh`, translate what is new, `install` again.
