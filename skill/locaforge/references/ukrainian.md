# Ukrainian for games: the rules

Translate the way a Ukrainian game localizer would write it, not word for word. A natural short line beats a faithful
long one. When the rules below and the game's glossary disagree, the glossary wins.

## Typography (the batch's `policy` says what this game uses; these are the defaults)

| | Write | Not |
|---|---|---|
| Apostrophe | `’` — п’ять, об’єкт, м’який, ім’я | `'` or `ʼ` |
| Quotes | «…», inside them „…“ | "…" |
| Dash | ` — ` with spaces: Життя — це гра | `-` or `–` as a dash |
| Ellipsis | `…` or `...` as the source has it | adding or removing one |
| Hyphen | будь-який, по-перше, темно-синій | a dash there |

Keep the source's line breaks, its trailing punctuation (a button has no full stop; a sentence keeps its own) and its
capitalization style. Ukrainian does not capitalize every word: "New Game" → «Нова гра», "Save and Exit" →
«Зберегти й вийти».

## Letters

Ukrainian has і, ї, є, ґ and has no ы, э, ъ, ё — a line with those is refused. Use ґ where the word has it (ґанок,
ґрунт, ґудзик, аґрус), и/і as in the dictionary (кінь, книга, історія), no «ь» after a hushing consonant at the end
(ніч, піч).

## Grammar that games get wrong

- **Gender from the context.** `speakerGender` decides the speaker's past tense and adjectives: "I'm ready" →
  «Я готова» (female) / «Я готовий» (male); "I found it" → «Я знайшла» / «Я знайшов». `listenerGender` decides forms
  addressed to the listener: "You were right" → «Ти мала рацію» / «Ти мав рацію». No gender given and no way to tell →
  choose a wording without gender («Готово», «Маю!») rather than guess.
- **The vocative.** Address a person in the vocative: «Олено, ходімо!», «Друже, зачекай», «Пане капітане!» — not the
  nominative. Foreign names that don't decline stay as they are.
- **ти / ви.** Decide once per pair of characters and keep it. A stranger, an elder, a superior → «ви» (lower case in
  speech); friends, enemies in a fight, a child → «ти». The interface speaks to the player without either where it can
  («Збережено», «Потрібно 5 монет»), otherwise «ви».
- **Buttons and menu items** are infinitives or nouns: «Зберегти», «Завантажити», «Скасувати», «Налаштування»,
  «Вийти» — not imperatives («Збережи»).
- **Numbers with words.** A line like "{0} coins" needs the game's plural form if the source has one. Keep the
  construct and give Ukrainian its forms:
  - Unity's `{X:plural:a|b}` AND the short `{X:a|b}` (no formatter name after the colon — the same plural): three
    forms, one|few|many:
    `{X:plural:{} монета|{} монети|{} монет}`, `{X:монета|монети|монет}`. A `{}` in each form (the number) and the
    form's tags repeated in each are right — the check compares form by form.
  - Unreal's `|plural(one=…)`: one, few, many, other — монета, монети, монет, монети.
  - Not a plural: `{X:cond:…}`, `{X:choose(…):…}` and branches like `=0?…` — keep their number of parts.

  When the source has no plural construct, choose a wording that survives any number: «Монет: {0}», «Рівень {0}».
- **Assembled sentences.** A fragment like "Requires " that the game glues to an item name: translate it so that the
  nominative fits after it («Потрібно: »), never a form that needs a case.

## Words

Write Ukrainian words where Ukrainian has them, and the terms players already know:

| English | Ukrainian |
|---|---|
| Settings / Options | Налаштування / Параметри |
| Save / Load | Зберегти / Завантажити |
| Continue / New Game / Quit | Продовжити / Нова гра / Вийти |
| Cancel / Confirm / Apply / Back | Скасувати / Підтвердити / Застосувати / Назад |
| On / Off, Enable / Disable | Увімк. / Вимк., Увімкнути / Вимкнути |
| Default | Типово |
| Quest / Objective | Завдання / Мета |
| Inventory / Equipment / Item | Інвентар / Спорядження / Предмет |
| Skill / Ability / Level / Experience | Навичка / Здібність / Рівень / Досвід |
| Health / Damage / Armor | Здоров’я / Шкода / Броня |
| Achievement / Difficulty | Досягнення / Складність |

Not Russian-shaped Ukrainian. The common slips and what to write instead — `locaforge problems <game> --kind russianism`
finds them in a game (LocaForge's short list: these and «Єсть!» → «Є!» — plus the words the person put on their own list from the
dictionary hints; the hints themselves are the person's to decide, an agent never sees or acts on them). A word a dictionary marks
but people use («доставка», «щупальце», «Схоже,», -ючий participles) or a rare one («глупота», «труд») is not a slip:

| Not | Write |
|---|---|
| приймати участь | брати участь |
| слідуючий | наступний |
| на протязі | протягом |
| любий (any) | будь-який |
| вірно, вірний (correct) | правильно, правильний |
| включити / виключити (a device, an option) | увімкнути / вимкнути |
| відмінити | скасувати |
| співпадати | збігатися |
| являється | є |
| так як | бо, оскільки |
| в якості | як |
| міроприємство | захід |
| давайте зробимо | зробімо |
| настройки, загрузка | налаштування, завантаження |
| самий кращий | найкращий |

## Names

A character, place or made-up term is written as the glossary says. Not in the glossary → transliterate by sound
(Zoe → Зої, Geralt → Ґеральт), keep it the same everywhere, and tell the person so it can go into the glossary. Names
of real things (the game's own title, brand names) stay as the game writes them.

**Key names are never translated:** Space, Shift, Ctrl, Alt, Esc, Tab, Enter, LT, RB, A / B / X / Y stay in English, alone
or inside a sentence («Утримуйте Shift, щоб бігти»). **A key's letter too:** "Press R" → «Натисніть R», never «К», the letter
the same key types in the Ukrainian layout, and never a Cyrillic look-alike (Е, А, С for E, A, C). Players know them as
they are printed. Look at what the word is first: "Enter" over a door is an action («Увійти»), "Delete" in a list of
saves too («Видалити»), "Space" on a star map is space. The words around a key are translated as usual: «Утримуйте»,
«Натисніть», «[Утримання]».

## Length

Ukrainian runs 15–25 % longer than English. In menus and on buttons prefer the shorter synonym, and stay within `max`
when the line has one. Abbreviate only as Ukrainian does (хв, с, год, тис., рів.).
