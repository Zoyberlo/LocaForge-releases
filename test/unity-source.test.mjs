// The source language of a Unity extraction (inventory 5b, 2026-12-04): which language each reader takes, never Russian
// (src/translate/russian.mjs), the same pick in every route, what the project is told it got — and the readers' other
// leaks found with it: Dialogue System auto-backups, Unity Localization asset tables, CSV headers, the field-text gate.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PY, py } from "./_python.mjs";
import { detectLocalization } from "../src/detect/unity-localization.mjs";
import { unitySource } from "../src/server/extract.mjs";
import * as store from "../src/translate/store.mjs";
import { NO_RUSSIAN } from "../src/translate/russian.mjs";
import { ROOT } from "../src/root.mjs";

const t = PY ? test : test.skip;
const APP = `_test_unity_source_${process.pid}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-unity-source-"));
after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(store.paths(APP).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APP), { recursive: true, force: true });
});

t("pick_language: the request, then English, then the first that isn't Russian (nor the target while another is there)", () => {
  const out = py(`from raw_lang import pick_language as p, is_russian as r
print(json.dumps([p(["de", "en-US"], "en"), p(["English", "French"], "en"), p(["zh-Hans", "en"], "zh"), p(["zh-Hans", "en"], "zh", True),
  p(["ru", "de"], "en"), p(["ru-RU", "zh-Hans"], "en"), p(["Russian", "Ukrainian"], "en"), p(["uk", "fr"], "en"), p(["ru", "RU", "rus"], "en"),
  p(["de", "ru"], "ru"), p(["en-GB", "en-US"], "en-US"),
  [r(c) for c in ["ru", "RU", "ru-RU", "ru_RU", "rus", "Russian", "Russian (Russia)", "Русский", "ru/"]],
  [r(c) for c in ["uk", "rue", "run", "ro", "Rusyn", "Українська", "", None]]]))`);
  assert.deepEqual(out, ["en-US", "English", "zh-Hans", "en", "de", "zh-Hans", "Ukrainian", "fr", null, "de", "en-US",
    Array(9).fill(true), Array(8).fill(false)]);
});

t("readers never take Russian: I2, a CSV, Yarn Spinner, Dialogue System, a Text Table, a loose folder", () => {
  const loose = path.join(tmp, "Loose_Data");
  fs.mkdirSync(path.join(loose, "StreamingAssets", "Localization"), { recursive: true });
  for (const [code, words] of [["ru", ["Начать", "Выход", "Опции", "Да", "Нет"]], ["de", ["Start", "Ende", "Optionen", "Ja", "Nein"]]])
    fs.writeFileSync(path.join(loose, "StreamingAssets", "Localization", code + ".json"), JSON.stringify(Object.fromEntries(words.map((w, i) => ["K" + i, w]))));
  const L = (title, value) => ({ title, value, typeString: "CustomFieldType_Localization" });
  const F = (title, value) => ({ title, value, typeString: "CustomFieldType_Text" });
  // a Russian-made game: its base field Russian, an "en" field beside it — empty on one entry
  const dbCoded = { conversations: [{ id: 1, dialogueEntries: [
    { id: 1, fields: [F("Dialogue Text", "Привет, это ты?"), L("en", "Hello, is it you?")] },
    { id: 2, fields: [F("Dialogue Text", "Пока, увидимся ещё."), L("en", "")] }] }], actors: [] };
  // only the base field, Russian: nothing is read from it
  const dbBare = { conversations: [{ id: 1, dialogueEntries: [{ id: 1, fields: [F("Dialogue Text", "Эй, подъём!")] }, { id: 2, fields: [F("Dialogue Text", "Ещё раз.")] }] }],
    actors: [{ id: 1, fields: [F("Name", "Игрок")] }] };
  const table = { m_languageKeys: ["Default", "German"], m_languageValues: [0, 1],
    m_fieldValues: [{ m_fieldName: "a", m_keys: [0, 1], m_values: ["Объём", "Umfang"] }, { m_fieldName: "b", m_keys: [0], m_values: ["Съесть ещё"] }] };
  const yarn = [{ id: "a:1", name: "ru", code: "ru", keys: ["line:1"], values: ["Игрок: Привет"] }, { id: "a:2", name: "de", code: "de", keys: ["line:1"], values: ["Spieler: Hallo"] }];
  const out = py(`import extract_unity as x
from collections import Counter
used = Counter()
i2 = {"mLanguages": [{"Name": "Russian", "Code": "ru"}, {"Name": "German", "Code": "de"}], "mTerms": [{"Term": "MENU/START", "TermType": 0, "Languages": ["Начать", "Starten"]}]}
ru_only = {"mLanguages": [{"Name": "Russian", "Code": "ru"}], "mTerms": [{"Term": "A", "TermType": 0, "Languages": ["Да"]}]}
lo = x.scan_loose_loc(${JSON.stringify(loose)}, "en")
print(json.dumps([x.read_i2(i2, "en", False, used)[0], x.read_i2(ru_only, "en")[0], x.i2_source_index(ru_only["mLanguages"], "en"),
  x.parse_csv("t", "Key,ru-RU,de-DE" + chr(10) + "HELLO,Привет,Hallo" + chr(10), "en", {}, False, used)[0],
  x.parse_csv("t", "Key,Russian,Русский" + chr(10) + "A,Да,Да" + chr(10), "en", {}),
  x.yarn_lines(${JSON.stringify(yarn)}, [{"name": "P", "base": "a:1", "locs": ["a:2"]}], "en", False, used)[0],
  x.read_dialogue_db(${JSON.stringify(dbCoded)}, "en")[0], x.read_dialogue_db(${JSON.stringify(dbBare)}, "en")[0],
  x.dialogue_meta(${JSON.stringify(dbBare)}, "en"), x.read_text_table(${JSON.stringify(table)}, "en")[0],
  lo["source"], [e["source"] for e in lo["files"][0]["entries"]], dict(used)]))`);
  assert.deepEqual(out[0], { "MENU/START": "Starten" }, "I2: German, the first column that isn't Russian");
  assert.deepEqual(out[1], {}, "an I2 source with only Russian gives nothing");
  assert.equal(out[2], null);
  assert.deepEqual(out[3], { HELLO: "Hallo" });
  assert.equal(out[4], null, "a CSV whose languages are all Russian is not read");
  assert.deepEqual(out[5], [["P", [["line:1", "Hallo", "Spieler"]]]], "Yarn: a Russian base is never the source");
  assert.deepEqual(out[6], { "1:1": "Hello, is it you?" }, "Dialogue System: no Russian base line among the English ones");
  assert.deepEqual(out[7], {}, "a database whose only text is Russian gives nothing — actors neither");
  assert.deepEqual(out[8], {}, "nor speaker names");
  assert.deepEqual(out[9], {}, "a Text Table: a Russian Default column never stands in (no English column; German isn't the source)");
  assert.equal(out[10], "de", "the loose folder says what it read");
  assert.deepEqual(out[11], ["Start", "Ende", "Optionen", "Ja", "Nein"]);
  assert.deepEqual(out[12], { de: 2, "de-DE": 1 }, "each reader says what it read (I2 and Yarn: de, the CSV: de-DE)");
});

t("games with English read as before: the request's column, the base text of an English database", () => {
  const out = py(`import extract_unity as x
i2 = {"mLanguages": [{"Name": "Russian", "Code": "ru"}, {"Name": "English", "Code": "en-US"}, {"Name": "German", "Code": "de"}],
      "mTerms": [{"Term": "A", "TermType": 0, "Languages": ["Да", "Yes", "Ja"]}]}
db = {"conversations": [{"id": 1, "dialogueEntries": [{"id": 1, "fields": [{"title": "Dialogue Text", "value": "Base line.", "typeString": ""},
      {"title": "en-US", "value": "", "typeString": "CustomFieldType_Localization"}, {"title": "fr", "value": "Ligne.", "typeString": "CustomFieldType_Localization"}]},
      {"id": 2, "fields": [{"title": "Dialogue Text", "value": "Old.", "typeString": ""}, {"title": "en-US", "value": "New.", "typeString": "CustomFieldType_Localization"}]}]}], "actors": []}
print(json.dumps([x.read_i2(i2, "en")[0], x.read_i2(i2, "de")[0], x.read_i2(i2, "zh", True)[0], x.read_dialogue_db(db, "en")[0]]))`);
  assert.deepEqual(out, [{ A: "Yes" }, { A: "Ja" }, { A: "Yes" }, { "1:1": "Base line.", "1:2": "New." }]);
});

t("CSV headers: en_US, region-coded English, a BOM, a Context column, more codes; the key column is never a language", () => {
  const cases = [
    ["Key,English,French", "Hello,Bonjour"], ["KEY,en_US,fr_FR,de_DE", "Hello,Bonjour,Hallo"], ["Key,Context,en-US,fr-FR", "the title,Hello,Bonjour"],
    ["Key,fr-FR,en-US", "Bonjour,Hello"], ["Key,English (US),French (France)", "Hello,Bonjour"], ["Key,en,tr,ar,hi", "Hello,Merhaba,Marhaba,Namaste"],
    ["Key,Notes,Deutsch,English", "a note,Hallo,Hello"], ["ID,English,Russian", "Hello,Привет"],
  ];
  const out = py(`import extract_unity as x
cases = ${JSON.stringify(cases)}
r = [x.parse_csv("t", h + chr(10) + "GREETING," + v + chr(10), "en", {}) for h, v in cases]
bom = x.parse_csv("t", chr(0xFEFF) + "English,French,Key" + chr(10) + "Hello,Bonjour,GREETING" + chr(10), "en", {})
named = x.parse_csv("t", "Key,Text" + chr(10) + "A,Hello" + chr(10), "en", {"names": ["t"]})
ru_cfg = x.parse_csv("t", "Key,Text,Russian" + chr(10) + "A,Hello,Привет" + chr(10), "en", {"names": ["t"], "sourceHeader": "Russian"})
print(json.dumps([[c and c[0] for c in r], r[1][1], bom, named, ru_cfg]))`);
  assert.deepEqual(out[0], Array(8).fill({ GREETING: "Hello" }));
  assert.deepEqual(out[1], ["en_US", "fr_FR", "de_DE"]);
  assert.deepEqual(out[2], [{ GREETING: "Hello" }, ["English", "French"]], "the BOM is not part of the header; the key column found by name");
  assert.deepEqual(out[3], [{ A: "Hello" }, []], "a config-named CSV without language headers: column 1, as before");
  assert.equal(out[4], null, "a config naming a Russian column is not read either");
});

t("Unity Localization: an AssetTable (asset GUIDs) is never text — by its class, or by its GUIDs when the class is unknown", () => {
  const rows = (vals) => ({ m_TableData: vals.map((v, i) => ({ m_Id: i + 1, m_Localized: v })) });
  const guid = "a73bf8d12dd8b204095507d681c74323";
  const out = py(`import extract_unity as x
print(json.dumps([x.ul_string_entries(${JSON.stringify(rows(["Hello"]))}, "UnityEngine.Localization.Tables.AssetTable"),
  x.ul_string_entries(${JSON.stringify(rows([guid, guid.toUpperCase()]))}, None),
  x.ul_string_entries(${JSON.stringify(rows([guid, "Hello"]))}, None),
  x.ul_string_entries(${JSON.stringify(rows([guid]))}, "UnityEngine.Localization.Tables.StringTable"),
  x.ul_string_entries(${JSON.stringify(rows(["Start", ""]))}, "UnityEngine.Localization.Tables.StringTable"),
  x.ul_asset_table("Game.CustomAssetTable"), x.ul_asset_table(None)]))`);
  assert.deepEqual(out, [null, null, { 1: guid, 2: "Hello" }, { 1: guid }, { 1: "Start" }, true, false]);
});

t("the field-text and raw-scan gate: real sentences with Transform / System. / .mp3 pass, the technical shapes don't", () => {
  const ok = ["Transform gear on the ground into {globals.shell_icon} Shells.", "What's that site to download .mp3s again?",
    "Welcome to the Solar System.", "The Transformer is broken.", "Transformer", "Plant the seeds near the river."];
  const bad = ["Transform", "Root/Transform", "System.String", "Uses System.Collections here", "song.mp3", "resources.assets", "Player.prefab",
    "data.csv", "Assets/Art/hero.png", "UnityEngine.Transform", "Assembly-CSharp", "m_Script", "PPtr<Transform>"];
  const out = py(`import extract_unity as x
print(json.dumps([[x.raw_translatable(s) for s in ${JSON.stringify(ok)}], [x.raw_translatable(s) for s in ${JSON.stringify(bad)}]]))`);
  assert.deepEqual(out[0], ok.map(() => true));
  assert.deepEqual(out[1], bad.map(() => false));
});

// main() with the workers replaced: parts arrive in the order given (as_completed order in a real run)
const MAIN = `import extract_unity as x, tempfile, os, io, contextlib, shutil
def run(parts, source="en", auto=False):
    def fake(tasks, workers, initargs, on_part):
        for i, p in enumerate(parts):
            q = dict(x.EMPTY_PART); q.update(p); q["unit"] = i; on_part(q)
    x.run_units = fake
    x.asset_files = lambda d, g=None: ["a"]
    x.work_units = lambda files, cfg: (files, 0)
    x.pick_workers = lambda units, extra=0: 1
    d = tempfile.mkdtemp(prefix="lf-test-unity-source-"); out = os.path.join(d, "out.json")
    sys.argv = ["extract_unity.py", d, source, out, ""] + (["--auto-source"] if auto else [])
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()): x.main()
    r = json.load(open(out, encoding="utf-8")); shutil.rmtree(d, ignore_errors=True)
    return {"source": r["source"], "guessed": r.get("sourceGuessed", False), "files": {f["file"]: {e["key"]: e["source"] for e in f["entries"]} for f in r["files"]}}
`;

t("Unity Localization: never Russian, the same pick whichever worker finishes first; English first when the source was a guess", () => {
  const out = py(`${MAIN}
ru = {"ul": {"ru": {"UI": {"1": "Начать игру"}}}}
zh = {"ul": {"zh-Hans": {"UI": {"1": "开始游戏"}}}}
en = {"ul": {"en": {"UI": {"1": "Start game"}}}}
print(json.dumps([run([ru, zh]), run([zh, ru]), run([ru]), run([zh, en], "zh"), run([zh, en], "zh", True), run([en, zh])]))`);
  assert.deepEqual(out[0], { source: "zh-Hans", guessed: true, files: { UI: { 1: "开始游戏" } } });
  assert.deepEqual(out[1], out[0]);
  assert.deepEqual(out[2].files, {}, "a game whose only tables are Russian: nothing");
  assert.notEqual(out[2].source, "ru");
  assert.equal(out[3].source, "zh-Hans", "the user's pick (no --auto-source) is honoured");
  assert.deepEqual(out[4], { source: "en", guessed: false, files: { UI: { 1: "Start game" } } }, "a guess yields to English");
  assert.deepEqual(out[5], { source: "en", guessed: false, files: { UI: { 1: "Start game" } } });
});

t("the project is told the language the readers read: German, not 'en' over German text; English when a guess met English", () => {
  const out = py(`${MAIN}
de = {"i2": {"A": "Ja", "B": "Nein"}, "picks": {"de": 2}, "systems": ["I2 Localization"]}
en = {"i2": {"A": "Yes", "B": "No"}, "picks": {"en-US": 2}, "systems": ["I2 Localization"]}
print(json.dumps([run([de]), run([en]), run([en], "zh", True), run([en], "zh"), run([de], "de", True)]))`);
  // (the user's "zh" with only English read: the project says en-US — what it holds — and isn't "for want of English")
  assert.deepEqual(out.map((r) => [r.source, r.guessed]), [["de", true], ["en", false], ["en", false], ["en-US", false], ["de", true]]);
});

t("Dialogue System: an auto-backup beside its database is left out; the only copy is kept, its actors beside the others", () => {
  const out = py(`${MAIN}
db = {"ds": {"Main DB": {"1:1": "Hello."}, "Dialogue System: actors": {"actor:1": "Hero"}}, "dsdbs": ["Main DB"], "systems": ["Dialogue System"]}
bk = {"ds": {"Main DB (Auto-Backup)": {"1:1": "Hello.", "1:2": "An older line.", "actor:1": "Old Hero", "actor:2": "Smith"}}, "dsdbs": ["Main DB (Auto-Backup)"]}
alone = {"ds": {"Other DB (Auto-Backup)": {"5:1": "Only here.", "actor:3": "Guard"}}, "dsdbs": ["Other DB (Auto-Backup)"]}
many = dict(db); many["ds"] = {"Main DB": {f"1:{i}": f"Line number {i} of the story." for i in range(1, 46)}}
many["raw"] = {"An older line, never shown.": [None], "A sentence only the raw scan sees.": [None]}
bk2 = {"ds": {"Main DB (Auto-Backup)": {"1:1": "An older line, never shown."}}, "dsdbs": ["Main DB (Auto-Backup)"]}
print(json.dumps([run([bk, db])["files"], run([db, bk, alone])["files"], run([bk2, many])["files"].get("Other text (heuristic)")]))`);
  assert.deepEqual(out[0], { "Main DB": { "1:1": "Hello." }, "Dialogue System: actors": { "actor:1": "Hero" } });
  assert.deepEqual(out[1], { "Main DB": { "1:1": "Hello." }, "Other DB (Auto-Backup)": { "5:1": "Only here." },
    "Dialogue System: actors": { "actor:1": "Hero", "actor:3": "Guard" } });
  // the raw scan read the backup's bytes too: its old wordings don't come back as heuristic text (While the Iron's Hot: 647)
  assert.deepEqual(Object.values(out[2]), ["A sentence only the raw scan sees."]);
});

test("detection: a video's or a sound bank's language is not a locale; a loc file's still is", () => {
  const game = (name, files) => {
    const root = path.join(tmp, name), data = path.join(root, `${name}_Data`);
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(data, f)), { recursive: true }); fs.writeFileSync(path.join(data, f), ""); }
    fs.mkdirSync(data, { recursive: true });
    return detectLocalization({ dataDir: data, scriptingBackend: "Mono" }).locales;
  };
  assert.deepEqual(game("Moon", ["StreamingAssets/Videos/DigitalSun_Chinese.mp4", "StreamingAssets/Audio/VO_Japanese.bank", "StreamingAssets/Audio/Voice_French.wem"]), []);
  assert.deepEqual(game("Loc", ["StreamingAssets/Videos/Intro_Chinese.mp4", "StreamingAssets/Localization/German.json", "StreamingAssets/Subtitles/Intro_Spanish.srt"]), ["de", "es"]);
});

test("the source every Unity tool runs with: the user's pick (never Russian), else pickSource with Steam's list — a guess", () => {
  store.setSource(APP, "Unity source", { source: "en", files: [{ file: "g", entries: [{ key: "k", source: "Hello" }] }] });
  assert.deepEqual(unitySource(APP, ["zh"]), { source: "zh", auto: true });
  assert.deepEqual(unitySource(APP, ["DE", "EN", "JA"]), { source: "en", auto: true }, "Morbid Metal: not 'DE'");
  assert.deepEqual(unitySource(APP, ["ru", "de"]), { source: "de", auto: true });
  store.setSteamLangs(APP, { locales: ["en", "fr", "zh-Hans"] });
  assert.deepEqual(unitySource(APP, ["zh"]), { source: "en", auto: true }, "Steam's cached list says English");
  store.setGameMeta(APP, { sourceOverride: "ja" });
  assert.deepEqual(unitySource(APP, ["en"]), { source: "ja", auto: false });
  store.setGameMeta(APP, { sourceOverride: "ru" });
  assert.deepEqual(unitySource(APP, ["ru", "en"]), { source: "en", auto: true }, "a Russian pick is never used");
});

test("the store refuses a Russian source and writes nothing", () => {
  const fresh = `${APP}_ru`;
  try {
    for (const source of ["ru", "ru-RU", "Russian", "rus"])
      assert.throws(() => store.setSource(fresh, "R", { source, files: [{ file: "g", entries: [{ key: "k", source: "Привет" }] }] }), { message: NO_RUSSIAN });
    assert.equal(store.getGame(fresh), null);
    assert.equal(store.getSource(fresh), null);
  } finally { fs.rmSync(store.paths(fresh).dir, { recursive: true, force: true }); }
});

// inventory 5b's unconfirmed (2026-12-04), each fixed from the code: the catalog's codes, the Ukrainian check, a BOM
test("the Addressables catalog: a Locale asset's 3-letter code is read whole ('(fil).asset'); uk-UA counts as Ukrainian", () => {
  const data = path.join(tmp, "Cat", "Cat_Data"), aa = path.join(data, "StreamingAssets", "aa");
  fs.mkdirSync(aa, { recursive: true });
  // "Locale-<code>" stays 2 letters: catalog.bin has no delimiter after it (a bounded 3-letter match misread Haste and Windblown)
  fs.writeFileSync(path.join(aa, "catalog.json"), JSON.stringify({ m_InternalIds: ["Locale-en", "Locale-pt-BR",
    "Locale-es-419", "Assets/Locales/Filipino (fil).asset", "Assets/Locales/Ukrainian (uk-UA).asset"] }));
  const r = detectLocalization({ dataDir: data, scriptingBackend: "Mono" });
  assert.deepEqual(r.locales, ["en", "es-419", "fil", "pt-BR", "uk-UA"]);
  assert.equal(r.ukrainianPresent, true);
});

t("a TextAsset's leading BOM is not text: an ink story is still seen, a JSON still parses", () => {
  const out = py(`from unity_common import textasset_text
class D:
    def __init__(s, b): s.m_Name, s.m_Script = "story", b
class O:
    def __init__(s, b): s.b = b
    def read(s): return D(s.b)
ink = '{"inkVersion":21,"root":[]}'
got = [textasset_text(O(b"\\xef\\xbb\\xbf" + ink.encode()))[1], textasset_text(O("\\ufeff" + ink))[1], textasset_text(O(ink.encode()))[1]]
print(json.dumps([g == ink for g in got] + [json.loads(got[0])["inkVersion"]]))`);
  assert.deepEqual(out, [true, true, true, 21]);
});
