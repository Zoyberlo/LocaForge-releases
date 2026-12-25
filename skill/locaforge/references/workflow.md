# The work in detail

## 1. The game

- `locaforge games` lists the installed games LocaForge recognizes (Steam). A game from a folder:
  `locaforge analyze "<folder>" --appid <a short id you choose, e.g. mygame>` — use the same folder and `--appid` in
  every later command for that game.
- `analyze` says: `engine`, `localization` (`system`, `locales`, `ukrainianPresent`), `recommendation.supported`,
  `knownLoc` (a Ukrainian localization that already exists, with a link), `update` (the game was updated since its text
  was extracted), `slots` (where a translation can go).
- **Stop and ask** when: the game already has Ukrainian or a known fan localization; `supported` is false (say the
  reason the answer gives); the game is online-only or has anti-cheat (a translation mod can get a player banned — the
  person decides).

## 2. The text

- `extract` reads the game's own text into a project and reports lines and blocks. A big Unity game takes minutes.
- Exit code 3 means the person must act: Python for Unity games (one click in LocaForge), or a key for an encrypted
  Unreal game that only the running game holds (LocaForge finds it from its window).
- "No text was found offline" = the game builds its text while running. Say so; don't work around it.
- After a game update (`status` → `gameUpdated`): `extract --fresh`. Translations follow their text; lines whose text
  changed come back as `stale` (`lines --state stale`), new lines as empty. A stale line of yours (Machine) is handed out again and `apply` takes it; a stale line a person wrote
  or proofread stays `protected` (leave it, or `--overwrite` only when the person says so).

## 3. The original language and the language to translate from

Two questions for the person, once per game, before the glossary and the first line:

1. **Which language is the original?** The one the developers wrote the game in. Bring your own guess with its evidence:
   the studio and its writers (the credits, the game's or the studio's own site), slips in the English that only make
   sense in another language. The studio's country alone proves nothing, since many studios write in English. Don't
   know → say so.
2. **Which language to translate from?** The one `lines` gives (`source` in its answer), unless the person wants
   another. Changing it means reading the game's text again, and that changes every line's id, so settle it before the
   first line. The person does it in LocaForge's Text tab, which offers the choice for Unreal games so far.

What each one decides:
- **The language you translate from** gives the sentence: what the line says, its length, its marks. The people who
  proofread compare your line with it.
- **The original** settles what that text leaves open or got wrong: a speaker's or an addressee's gender, ти / ви,
  one listener or several, a pun, a word its translator misread ("Prevent Yua" for the French «Prévenir Yua» = tell her).
  Where the two are simply different sentences, follow the one you translate from: it is usually the studio's own
  rewrite, and the lines around it follow it too.
- **The game's other official languages** are hints for a doubt and for a check afterwards, never a text to translate.
  They also show **how long a text may be**: the menus were drawn to fit all of them, so a button, a setting or a label
  no longer than the longest of them should fit. Ukrainian often runs longer than English. Where it is longer than all
  of them, look for a shorter wording with the same meaning («Повне здоров’я» for "HP at max", not «Здоров’я на
  максимумі»). Leave whole sentences and dialogue alone: the game wraps those. Never cut the meaning to save a letter.
- **Short labels are where the English misleads most:** "Store", "Setting", "Full", "Check" can each be a noun or a verb.
  Read them against the original and the other languages when the person gave you their texts; otherwise judge by the
  neighbours and ask.
- **Never Russian,** in any of these roles. The original is Russian → tell the person, translate from English, and check
  doubts against the other languages.

`lines` carries only the language you translate from. So when a doubt needs the original and the person hasn't given
you its text, translate as well as you can and put it in `question` ("The original is French: does the French say
« tu » or « vous » here?"). Never open the game's files to look, and never say a line was checked against the original
when it wasn't. In your report name both languages and what was checked against which.

## 4. Names and terms before lines

Read a first batch of each block without translating it (`lines --block dialogue --limit 60`), list the characters,
places and recurring terms, and agree with the person how each is written in Ukrainian and each character's gender.
Save them with `glossary add`. A wrong name repeated 400 times is the most expensive mistake there is.

How names were settled for a whole game (Hollow Knight: Silksong, 2026-12) — offer it when the person has no rule:
- Look at the game's official translations (its other languages — never Russian): a name German, French or Spanish
  keep as it is → transliterate it (Shakra → Шакра); a name that means something → translate it (Widow → Вдова,
  Bellhart → Дзвоносерце).
- A character's gender comes from the game's own pronouns; when the Ukrainian noun of a translated name has another
  gender, change the name or say so (Bell Beast → «Дзвонова бестія», feminine).
- Not sure between two renderings? Save one and put the other in the term's note as «вар.: …» — the person picks.
- Add only terms that occur in the English text.

## Several agents on one game

When the person runs more than one agent: split the work by `--group` (never two agents on one group), give every agent
the same written brief (the original language and the one to translate from, the voices, ти / ви, the terms, the typography), let each write the terms it had to coin into a
file of its own instead of `glossary add`, and have one agent take those into the glossary between rounds. At the end
one agent reads across the groups for what must agree: titles split into pieces, forms of address, a character's own
words.

## 5. Translating

- Work in the order: `ui`, `tutorial`, `items`, `quests`, `names`, `dialogue`, `other` — the player meets the menus
  first, and their terms then appear in dialogue.
- One batch = one `lines` call (40 lines by default; `--limit` up to 200, `--chars` bounds its size). Translate the whole
  batch, `apply`, deal with `rejected` and `warnings`, then ask for the next: an applied line no longer comes back,
  so `lines` always gives what is left. `left` says how much.
- `repeats` on a line: the same text of three words or more (same speaker and listener) elsewhere is filled with your
  translation. Shorter texts come one line at a time — give each the form its place needs (`key`, `group`).
- At the end of a game (or a group): `apply <game> --copy-technical [--group <name>]` copies the lines with no letters
  ("...", "-", "{0}"), which `lines` never gives out; `technical` in a batch says how many are left.
- Don't page the default batches: an applied line leaves the set by itself. `--after <the last id of the previous
  batch>` is for lines that stay in the set — your own (`--state machine`), the whole game (`--state all`) — and for
  reading ahead without translating, as when you collect the names.
- Long sessions: report progress to the person after each block (`status`), not after each batch.

## 6. Checking

- `problems` lists lines the checks flagged, with the kinds. `placeholders` and `tags` are errors that can break the
  game; fix every one. The rest are warnings — fix real mistakes, leave deliberate choices.
- `--kind consistency` = the same source translated in two ways: pick one, unless the contexts differ.
- You cannot see the game. Say plainly what was checked (the rules, the read-back) and what was not (how it looks).

## 7. Into the game

- `slots` tells whether a slot must be chosen. A slot is one of the game's existing languages that the translation
  takes the place of; that language stops being available until `uninstall`. The person chooses it. Never Russian.
  With `newLanguage` in the answer nothing has to give way: `install` adds Ukrainian as a language of its own.
- `install --pseudo` puts a pseudo-translation of every line in (Ukrainian letters added, lines made longer): the
  person sees in the game which text LocaForge reaches, whether the fonts have ї є ґ і, and what overflows.
- After `install`, tell the person how to see it (`engines.md`) and that the result is machine translation.
- `uninstall` restores the game exactly. Do it when the person asks, or before you finish if they only wanted a test.

## 8. A package for players

`package --out <folder>` builds a zip with LocaForge's installer (no game files in it). Its label says "machine
translation, not proofread" while any line is still Machine — that is not yours to change. Version, authors and notes:
`--version`, `--authors`, `--notes`. Publishing it is the person's step.
