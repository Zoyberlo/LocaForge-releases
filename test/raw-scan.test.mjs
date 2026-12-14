// Unity raw scan (tools/extract_unity.py + tools/raw_lang.py): drop the game's OTHER languages and technical
// strings before the cap, never English lines. Cases are real lines from Chained Echoes / Valheim / PEAK.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PY, py } from "./_python.mjs";

const t = PY ? test : test.skip;

t("language guess keeps English lines that look foreign", () => {
  const en = ["Don't worry about ME! I'm as fit as a fiddle!", "Ser Glenn, a message!", "W-w-w-what?", "Bronze Pendant",
    "Ten", "A white door...", "Welcome to L'yehr!", "Press E to interact", "Y Button", "Tettå", "Jörmundling",
    "C'mon, let's go!", "Die, monster!", "Hugin: Hoe", "Jack-o-turnip", "Mere humans?!", "Barkeeper! Amber ale!",
    "Har, har, har.", "Get 'em!", "Hello {player_name}, welcome!"];
  const out = py(`from raw_lang import is_source_language as f\nprint(json.dumps([s for s in ${JSON.stringify(en)} if not f(s, "en")]))`);
  assert.deepEqual(out, []);
});

t("language guess drops French/German/Spanish/Polish lines from an English game", () => {
  const foreign = ["Danke! Lass von dir hören!", "D-Du bist verrückt!", "C-C’est horrible !", "J’y crois pas !",
    "Le Cardinal.", "Merci beaucoup !", "Ein Trick?", "¿Dónde está la salida?", "Wszystko w porządku, idziemy.",
    "Bitte verrate es nicht Seiner Exzellenz!", "Wouf !", "Ce sont de sacrées traces de monstres.", "Genug!"];
  const out = py(`from raw_lang import is_source_language as f\nprint(json.dumps([s for s in ${JSON.stringify(foreign)} if f(s, "en")]))`);
  assert.deepEqual(out, []);
});

t("language guess is relative to the source; non-Latin sources are not guessed", () => {
  const out = py(`from raw_lang import is_source_language as f
print(json.dumps([f("Bonjour, comment ça va ?", "fr"), f("Where are you going? I don't know.", "fr"),
                  f("Hello there", "ja"), f("Ще не вмерла", "en"), f("Hola, ¿qué tal?", "es-419")]))`);
  assert.deepEqual(out, [true, false, true, false, true]);
});

t("label_lang reads language tags, including Dialogue System field titles", () => {
  const out = py(`from raw_lang import label_lang as f
print(json.dumps([f(s) for s in ["fr", "Menu Text fr", "Display Name de", "pt-BR", "zh_Hans", "jp", "English",
                                  "Dialogue Text", "Sequence", "Title", "a much longer sentence than a label"]]))`);
  assert.deepEqual(out, ["fr", "fr", "de", "pt", "zh", "ja", "en", null, null, null, null]);
});

t("technical strings are not text: asset IDs, scripts, conditions, database paths", () => {
  const junk = ["Tile_Nhysa Park_2254", "Tile_Elrant Mushroom Forest_482", "required SetDialoguePanel(false, immediate);\nContinue()@4;",
    'CheckState("el_gotWaterOfLife",false,0,"") == true', "Main Quest/Act 4/Part 2/Heading For Raminas",
    "bet = 1", "points < 9 and points >= 6"];
  const text = ["Play/Pause", "To open your inventory press $KEY_Inventory.", "Hello {player_name}, welcome!",
    "Use a Soul? (Souls: [lua(AmountSouls())])", "PRESS AN INPUT<br><size=125%><color=#DDBE55>@</color></size>",
    "Yes / No / Cancel", "Where did you go? Out/in/around.", "PLAYER_2 HAS JOINED THE GAME!",
    "      SURNAME :    Hayes\n         D.O.B. :    1/12/54\nDATE OF ISSUE :   1/10/84",
    'Esther has a large vacuum, aka a western desperado/cowgirl; rhyme it with "tomb"/"vacuum"'];
  const out = py(`import extract_unity as x
print(json.dumps([[s for s in ${JSON.stringify(junk)} if not x.raw_technical(s)], [s for s in ${JSON.stringify(text)} if x.raw_technical(s)]]))`);
  assert.deepEqual(out, [[], []]);
});

t("raw scan: strings under a trusted other-language label are dropped, untrusted labels fall back to the guess", () => {
  // Dialogue System layout: Field{title, value, type:int, typeString}. Titles "fr"/"de" label the translations.
  const out = py(`import extract_unity as x
def ser(s):
    b = s.encode("utf-8"); return len(b).to_bytes(4, "little") + b + b"\\0" * ((4 - len(b) % 4) % 4)
def field(title, value): return ser(title) + ser(value) + (0).to_bytes(4, "little") + ser("")
data = b"".join(field("Dialogue Text", f"Hello there, traveler number {i}.") + field("fr", f"Bonjour, voyageur numéro {i}.")
                + field("de", f"Hallo, Reisender Nummer {i}.") for i in range(25))
data += field("No", "No thanks.") + field("it", "Ciao a tutti, amici!") + field("Title", "Glenn!") + field("fr", "Glenn!")
rawset = {}
for s, label in x.scan_raw_strings(data): rawset.setdefault(s, set()).add(label)
kept, dropped = x.raw_language_filter(rawset, "en")
print(json.dumps({"kept": sorted(kept), "dropped": dropped, "labels": sorted({l for v in rawset.values() for l in v if l})}))`);
  assert.equal(out.kept.filter((s) => s.startsWith("Hello there")).length, 25);
  assert.ok(out.kept.includes("No thanks."), "an untrusted label ('No', seen once) must not drop its text");
  assert.ok(out.kept.includes("Glenn!"), "a string also seen unlabelled is judged by the guess, not the label");
  assert.ok(!out.kept.includes("Ciao a tutti, amici!"), "untrusted 'it' label → the word guess drops Italian");
  assert.equal(out.kept.filter((s) => /Bonjour|Hallo/.test(s)).length, 0);
  assert.ok(!out.kept.includes("de"), "a trusted tag is not itself text (\"de\" passes as a word)");
  assert.deepEqual(out.dropped, { label: 51, guess: 1 });
  assert.deepEqual(out.labels, ["No", "de", "fr", "it"]);
});
