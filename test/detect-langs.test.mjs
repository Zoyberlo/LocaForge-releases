// The language scan (tools/detect_langs.py): a language name counts only where a language LIST lives. Shapes are
// real: Cuphead's language enum (small object) and its table naming 30 languages in every language (big object —
// it ships 12), Long Gone Days' selector inside a 7.5 MB table, I2's mLanguages ("English", "en").
import { test } from "node:test";
import assert from "node:assert/strict";
import { PY, py } from "./_python.mjs";

const t = PY ? test : test.skip;

const scan = (cases) => py(`import detect_langs as d
def ser(strings, size=0):
    b = bytearray()
    for s in strings:
        e = s.encode("utf-8"); b += len(e).to_bytes(4, "little") + e
        while len(b) % 4: b += b"\\0"
    return bytes(b) + b"\\0" * max(0, size - len(b))
cases = ${JSON.stringify(cases)}
print(json.dumps([sorted(d.names_in(ser(s, n))) for s, n in cases]))`);

t("small object: every language name counts — enum-style names included (Cuphead's language list)", () => {
  const cuphead = ["D", "English", "French", "Italian", "German", "SpanishSpain", "SpanishAmerica", "Korean", "Russian", "Polish",
    "PortugeseBrazil", "Japanese", "SimplifiedChinese"];
  assert.deepEqual(scan([[cuphead, 0], [["Italian"], 0]]), [
    ["de", "en", "es", "es-419", "fr", "it", "ja", "ko", "pl", "pt-BR", "ru", "zh-Hans"], ["it"]]);
});

t("big object: a lone name in a text table is a translated word, not a language of the game", () => {
  const table = ["LanguageUkrainian", "IN-GAME", "Ukrainian", "Ukrainien", "Ucraino", "Ukrainisch",
    "LanguageArabic", "Do Not Translate", "Arabic", "Arabe", "Arabo", "LanguageGerman", "German", "Allemand", "Deutsch"];
  assert.deepEqual(scan([[table, 100000]]), [[]]);
});

t("big object: a run of different languages one after another is a list (Long Gone Days' selector)", () => {
  const run = ["settings-resolution-lang", "English", "Français", "Deutsch", "Español", "Português", "繁體中文", "Русский", "简体中文",
    "Japanese", "UI_BotMenu_SelectCategory"];
  const two = ["Key", "English", "German", "Other text"];
  assert.deepEqual(scan([[run, 100000], [two, 100000]]), [["de", "en", "es", "fr", "ja", "pt", "ru", "zh-Hans", "zh-Hant"], []]);
});

t("big object: a name followed by its own code counts (I2 mLanguages); another code does not", () => {
  assert.deepEqual(scan([[["English", "en", "Ukrainian", "uk-UA"], 100000], [["Ukrainian", "ru"], 100000]]), [["en", "uk"], []]);
});
