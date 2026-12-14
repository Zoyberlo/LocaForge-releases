// Structured Unity readers (tools/extract_unity.py): I2 Localization, Pixel Crushers Dialogue System, static UI text.
// Shapes mirror real data: Moonlighter / Bō (I2 >= 2.8 LanguageSourceAsset) and Chained Echoes (Dialogue System).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PY, UNITYPY, py } from "./_python.mjs";

const t = PY ? test : test.skip;
const tu = UNITYPY ? test : test.skip;      // the UnityFS readers decompress through UnityPy

const I2 = {
  mSource: {
    mLanguages: [
      { Name: "MAX (Length)", Code: "", Flags: 1 }, { Name: "Translate Info", Code: "", Flags: 1 },
      { Name: "English (United States)", Code: "en-US", Flags: 0 }, { Name: "Ukrainian", Code: "uk", Flags: 0 },
    ],
    mTerms: [
      { Term: "UI/Back", TermType: 0, Languages: ["150", "DONE", "Back", "Назад"] },
      { Term: "FONT_BIG", TermType: 1, Languages: ["", "DON'T TRANSLATE", "Fairfax", ""] },
      { Term: "Assets/Dyslexic", TermType: 9, Languages: ["", "", "Fonts/OpenDyslexic", ""] },
      { Term: "UI/Empty", TermType: 0, Languages: ["", "", "", ""] },
    ],
  },
};

t("I2: nested mSource, source column by code, text terms only, real language columns", () => {
  const out = py(`import extract_unity as x
src = x.i2_source_data(${JSON.stringify(I2)})
old = x.i2_source_data(${JSON.stringify(I2.mSource)})          # pre-2.8 LanguageSource: mTerms at the top
print(json.dumps([x.read_i2(src, "en")[0], x.i2_languages(src["mLanguages"]), old is not None,
                  x.i2_source_index(src["mLanguages"], "en"), x.i2_source_index(src["mLanguages"], "English"),
                  x.i2_source_index([{"Name": "MAX (Length)", "Code": ""}, {"Name": "French", "Code": "fr"}], "en"),
                  sorted(x.read_i2(src, "en")[2])]))`);
  // Every term NAME, of any type and with or without text, is known: the raw scan of the asset must not offer them.
  assert.deepEqual(out, [{ "UI/Back": "Back" }, ["en-US", "uk"], true, 2, 2, 1,
    ["Assets/Dyslexic", "FONT_BIG", "UI/Back", "UI/Empty"]]);
});

const f = (title, value, typeString = "CustomFieldType_Text") => ({ title, value, type: 0, typeString });
const L = (title, value) => f(title, value, "CustomFieldType_Localization");
const DB = {
  m_Name: "Dialogue Database Main",
  conversations: [{
    id: 7, fields: [f("Title", "NPC/Valve")],
    dialogueEntries: [
      { id: 0, fields: [f("Dialogue Text", ""), f("Sequence", "None()")] },                       // START node
      { id: 1, fields: [f("Actor", "2"), f("Dialogue Text", "Keep the lid closed!"), L("fr", "Gardez le couvercle fermé !"), L("de", "Lass den Deckel zu!"), f("Sequence", "required SetContinueMode(false);")] },
      { id: 2, fields: [f("Menu Text", "Leave it."), f("Dialogue Text", "I'll leave it."), L("Menu Text fr", "Laisser.")] },
      { id: 3, fields: [f("Dialogue Text", "Base text"), L("en", "English override")] },          // filled source-language field wins
      { id: 4, fields: [f("Dialogue Text", "...")] },                                                  // no letters
    ],
  }],
  actors: [
    { id: 2, fields: [f("Name", "Researcher"), f("Display Name", ""), L("Display Name jp", "研究者")] },
    { id: 3, fields: [f("Name", "???(2)"), f("Display Name", "???")] },
  ],
  items: [{ id: 5, fields: [f("Name", "q_valve"), f("Display Name", "The Valve"), f("Description", "Close it."), f("Entry 1", "Find the valve.")] }],
};

t("Dialogue System: ids as keys, exact languages from Localization fields, actors and quests", () => {
  const out = py(`import extract_unity as x
rows, langs, foreign = x.read_dialogue_db(${JSON.stringify(DB)}, "en")
print(json.dumps([rows, sorted(langs), sorted(foreign)]))`);
  assert.deepEqual(out[0], {
    "7:1": "Keep the lid closed!", "7:2": "I'll leave it.", "7:2:menu": "Leave it.", "7:3": "English override",
    "actor:2": "Researcher", "item:5:Display Name": "The Valve", "item:5:Description": "Close it.", "item:5:Entry 1": "Find the valve.",
  });
  assert.deepEqual(out[1], ["de", "en", "fr", "ja"]);
  assert.deepEqual(out[2], ["Gardez le couvercle fermé !", "Laisser.", "Lass den Deckel zu!", "研究者"]);   // the raw extras drop these
});

// Bō wires Dialogue System to I2: the same line is in both, the term named after its conversation and entry. Listed
// once, as the I2 term, with the DS copy's context (DEF-18) — matched by that name, never by text; the term's own wins.
t("Dialogue System lines also in I2: listed once, the term named after the entry takes its speaker, listener and scene", () => {
  const C = "Dialogue System/Conversation/";
  const out = py(`import extract_unity as x
C = ${JSON.stringify(C)}
i2 = {C + "NPC.Valve/Entry/001/00_Main/Researcher/Dialogue Text": "Keep the lid closed!",
      C + "NPC.Valve/Entry/002/00_Main/Player/Dialogue Text": "Yes.", C + "NPC.Valve/Entry/002/00_Main/Player/Menu Text": "Yes!",
      C + "Gate/Entry/005//Dialogue Text": "Halt.", C + "Lost/Entry/001//Dialogue Text": "Hm.",
      "UI/Yes": "Yes.", "Dialogue System/Actor/Guard/Display Name": "Guard"}
i2meta = {C + "Gate/Entry/005//Dialogue Text": {"speaker": "Captain", "max": "20"}}
ds = {"Main": {"7:1": "Keep the lid closed!", "7:2": "Yes.", "7:2:menu": "Yes!", "8:5": "Halt.", "8:6": "Only in DS."}}
m2 = {"speaker": "Player", "listener": "Researcher", "scene": "NPC/Valve"}
dsmeta = {"Main": {"7:1": {"speaker": "Researcher", "listener": "Player", "scene": "NPC/Valve"}, "7:2": m2, "7:2:menu": m2,
                   "8:5": {"speaker": "Guard", "scene": "Gate"}, "8:6": {"speaker": "Guard", "scene": "Gate"}}}
print(json.dumps(x.i2_ds_groups(i2, i2meta, ds, dsmeta)))`);
  const e = (key, source, ctx = {}) => ({ key, source, target: "", ...ctx });
  assert.deepEqual(out[0], [
    e(`${C}NPC.Valve/Entry/001/00_Main/Researcher/Dialogue Text`, "Keep the lid closed!", { speaker: "Researcher", listener: "Player", scene: "NPC/Valve" }),
    e(`${C}NPC.Valve/Entry/002/00_Main/Player/Dialogue Text`, "Yes.", { speaker: "Player", listener: "Researcher", scene: "NPC/Valve" }),
    e(`${C}NPC.Valve/Entry/002/00_Main/Player/Menu Text`, "Yes!", { speaker: "Player", listener: "Researcher", scene: "NPC/Valve" }),
    e(`${C}Gate/Entry/005//Dialogue Text`, "Halt.", { speaker: "Captain", scene: "Gate", max: "20" }),   // the term's own wins
    e(`${C}Lost/Entry/001//Dialogue Text`, "Hm."),                                                    // no such conversation
    e("UI/Yes", "Yes."),                                                        // same text as a dialogue line: no context
    e("Dialogue System/Actor/Guard/Display Name", "Guard"),
  ]);
  assert.deepEqual(out[1], [["Main", [e("8:6", "Only in DS.", { speaker: "Guard", scene: "Gate" })]]]);
  assert.equal(out[2], 4);
});

t("UI text: TMP / UI.Text layouts are recognized; placeholders, IDs and numbers are not text", () => {
  const out = py(`import extract_unity as x
print(json.dumps([x.ui_text_field(["m_text", "m_fontAsset", "m_fontSize"]), x.ui_text_field(["m_Text", "m_FontData"]),
                  x.ui_text_field(["m_Text", "m_Name"]), x.ui_text_field(["mText", "mTrueTypeFont"]),
                  [s for s in ["Game Paused", "New Text", "Lorem ipsum dolor", "20", "ERR_NO_ROLLUPLOADED", "LOCK", "Crafting IV"] if x.ui_text_ok(s)]]))`);
  assert.deepEqual(out, ["m_text", "m_Text", null, "mText", ["Game Paused", "LOCK", "Crafting IV"]]);
  const sent = py(`import extract_unity as x
print(json.dumps([s for s in ["We'll talk more at Basecamp!", "What did the kid order?", "<b>Well done.</b>", "Water Surface VFX",
                              "Biome3Start AnchorBoom - FireClaws", "Hmm.", "Debug/Force Desync"] if x.raw_sentence(s)]))`);
  assert.deepEqual(sent, ["We'll talk more at Basecamp!", "What did the kid order?", "<b>Well done.</b>"]);   // raw extras keep these
});

t("Pixel Crushers Text Table: Default column is the source, a named source column wins, languages reported", () => {
  const table = {
    m_Name: "Localized Items", m_languageKeys: ["Default", "French", "Ukrainian", "English"], m_languageValues: [0, 1, 10, 11],
    m_fieldValues: [
      { m_fieldName: "item_1", m_keys: [0, 1, 10], m_values: ["Iron Bar", "Barre de fer", "Залізний злиток"] },
      { m_fieldName: "item_2", m_keys: [0, 11], m_values: ["old", "Steel Plate"] },
      { m_fieldName: "item_3", m_keys: [0], m_values: [""] },
    ],
  };
  const out = py(`import extract_unity as x
rows, langs, foreign = x.read_text_table(${JSON.stringify(table)}, "en")
print(json.dumps([rows, sorted(langs)]))`);
  assert.deepEqual(out, [{ item_1: "Iron Bar", item_2: "Steel Plate" }, ["en", "fr", "uk"]]);
});

// Yarn Spinner, as Dungeons of Hinterberg ships it: a Localization string table per language (named by the bare code),
// each YarnProject listing its own; the credits are a second project with a "Default (en)" table.
const YARN = {
  locs: [
    { id: "resources.assets:1", name: "en", code: "en", keys: ["line:04b64f2", "line:0d61503", "line:0e5b3c1", "line:0a1", "line:0a2", "line:04b64f2"],
      values: ["Player: [thought/]Corroded metal.", "TV: NEWS ANCHOR: And in local news.", "Muesli \\[1 extra HP slot\\]", "Player: [silent/]...",
        "Player:[thought/]The inn is packed.", "Player: a second copy of an id"] },
    { id: "resources.assets:2", name: "de", code: "de", keys: ["line:04b64f2"], values: ["Player: [thought/]Rostiges Metall."] },
    { id: "resources.assets:3", name: "Default (en)", code: "en", keys: ["line:Credits.yarn-Credits-0", "line:Credits.yarn-Credits-1"],
      values: ["H1: {0}", "Name: Regina Reisinger"] },
    { id: "cab-1f2e:9", name: "fr", code: "fr", keys: ["line:z"], values: ["Bonjour"] },          // no project lists it
  ],
  projects: [
    { name: "HB_YarnProject", base: "resources.assets:1", locs: ["resources.assets:1", "resources.assets:2"] },
    { name: "Credits_YarnProject", base: "resources.assets:3", locs: ["resources.assets:3"] },
  ],
};

t("Yarn Spinner: line ids as keys, the character as the speaker, markup kept, a group per project", () => {
  const out = py(`import extract_unity as x
y = json.loads(${JSON.stringify(JSON.stringify(YARN))})
g, codes, foreign = x.yarn_lines(y["locs"], y["projects"], "en")
gde, _, fde = x.yarn_lines(y["locs"], y["projects"], "de")
print(json.dumps([g, sorted(codes), sorted(foreign), gde, "Player: [thought/]Corroded metal." in fde,
                  x.yarn_kind(["m_Name", "_LocaleCode", "_stringTable", "_assetTable"]), x.yarn_kind(["compiledYarnProgram", "baseLocalization", "localizations"]),
                  x.yarn_split("Henning: Hi! I'm Henning."), x.yarn_split("A boat ride? \\\\[Increase Relaxation\\\\]"), x.yarn_split("<b>Gems</b>: valuable")]))`);
  assert.deepEqual(out[0], [
    ["HB_YarnProject", [["line:04b64f2", "[thought/]Corroded metal.", "Player"], ["line:0d61503", "NEWS ANCHOR: And in local news.", "TV"],
      ["line:0e5b3c1", "Muesli \\[1 extra HP slot\\]", ""], ["line:0a2", "[thought/]The inn is packed.", "Player"]]],
    ["Credits_YarnProject", [["line:Credits.yarn-Credits-1", "Regina Reisinger", "Name"]]],
  ], "a line without a letter outside its markup is not text; an id once");
  assert.deepEqual(out[1], ["de", "en", "fr"]);
  assert.deepEqual(out[2], ["Bonjour", "Player: [thought/]Rostiges Metall."], "the other languages' lines are never source");
  assert.deepEqual(out[3], [["HB_YarnProject", [["line:04b64f2", "[thought/]Rostiges Metall.", "Player"]]],
    ["Credits_YarnProject", [["line:Credits.yarn-Credits-1", "Regina Reisinger", "Name"]]]], "a project without the source language: its base");
  assert.equal(out[4], true);
  assert.deepEqual(out.slice(5), ["loc", "project", ["Henning", "Hi! I'm Henning."], ["", "A boat ride? \\[Increase Relaxation\\]"], ["", "<b>Gems</b>: valuable"]]);
});

// A PlayMaker FSM as Blue Prince serializes it: parallel ActionData lists over one list per parameter type.
const PM = { gameObject: 20, fsmString: 18, string: 3, array: 12, fsmVar: 39, fsmProperty: 36 };
const S = (value, useVariable = false) => ({ useVariable, name: useVariable ? "Who" : "", value });
const FSM = {
  name: "FSM",
  variables: { stringVariables: [{ name: "DESCRIPTION", value: "A very modest recessed space used for storage." }, { name: "ROOM NAME", value: "Empty Closet" }, { name: "Blank", value: " " }] },
  states: [{
    name: "Show", description: "Shows the room card.", actionData: {
      actionNames: ["HutongGames.PlayMaker.Actions.SetFsmInt", "HutongGames.PlayMaker.Actions.setTextmeshProText", "HutongGames.PlayMaker.Actions.ArrayListAdd",
        "HutongGames.PlayMaker.Actions.SetProperty", "HutongGames.PlayMaker.Actions.SelectRandomString", "HutongGames.PlayMaker.ActionsInternal.Header"],
      actionStartIndex: [0, 3, 5, 8, 9, 12],
      paramName: ["gameObject", "fsmName", "variableName", "gameObject", "textString", "gameObject", "reference", "variable", "targetProperty", "strings", "", "", "comment"],
      paramDataType: [PM.gameObject, PM.fsmString, PM.fsmString, PM.gameObject, PM.fsmString, PM.gameObject, PM.fsmString, PM.fsmVar, PM.fsmProperty, PM.array, PM.fsmString, PM.fsmString, PM.string],
      paramDataPos: [0, 0, 1, 1, 2, 2, 3, 0, 0, 0, 4, 5, 0],
      fsmStringParams: [S("FSM"), S("NewCursor"), S("<color=#CD0D1F>RED</color>"), S("messages"), S("Landry Willis"), S("Rebecca Gladstone", true)],
      stringParams: ["Textless textures are used on handheld devices."],
      fsmVarParams: [{ useVariable: false, type: 4, stringValue: "0001 Hey Simon! How was your first day on the estate?" }],
      fsmPropertyParams: [{ PropertyName: "text", StringParameter: S("offline") }],
    },
  }],
};

t("PlayMaker: an FSM's string parameters and string variables as field paths; names, notes and variable references are not", () => {
  const out = py(`import extract_unity as x
print(json.dumps([x.playmaker_strings(json.loads(${JSON.stringify(JSON.stringify(FSM))})),
                  x.playmaker_fsm(["fsm", "fsmTemplate"], "PlayMakerFSM"), x.playmaker_fsm(["fsm"], "HutongGames.PlayMaker.FsmTemplate"),
                  x.playmaker_fsm(["fsm"], "MyFsmHolder"), x.playmaker_strings(None)]))`);
  assert.deepEqual(out[0], [
    ["PlayMakerFSM.variables.DESCRIPTION", "A very modest recessed space used for storage."],
    ["PlayMakerFSM.variables.ROOM NAME", "Empty Closet"],
    ["PlayMakerFSM.setTextmeshProText.textString", "<color=#CD0D1F>RED</color>"],
    ["PlayMakerFSM.ArrayListAdd.variable", "0001 Hey Simon! How was your first day on the estate?"],
    ["PlayMakerFSM.SetProperty.targetProperty.text", "offline"],
    ["PlayMakerFSM.SelectRandomString.strings", "Landry Willis"],                           // an array's elements follow it, unnamed
  ]);
  assert.deepEqual(out.slice(1), [true, true, false, []]);
});

tu("data.unity3d: uncompressed size read from the UnityFS header only (RAM gate input)", () => {
  const out = py(`import struct, os, tempfile, unity_common as u
Z = bytes(1)                                                              # one NUL (no escapes through JS)
blocks = struct.pack(">16si", bytes(16), 2) + struct.pack(">IIH", 100, 60, 0) + struct.pack(">IIH", 50, 50, 0) + struct.pack(">i", 0)
head = b"UnityFS" + Z + struct.pack(">I", 6) + b"5.x.x" + Z + b"2019.4.1f1" + Z
head += struct.pack(">qIII", 0, len(blocks), len(blocks), 0x40)          # blocks info right after the header, uncompressed
p = os.path.join(tempfile.mkdtemp(), "data.unity3d")
open(p, "wb").write(head + blocks + bytes(160))
q = os.path.join(os.path.dirname(p), "not-a-bundle"); open(q, "wb").write(b"UnityWeb" + Z + b"junk")
print(json.dumps([u.bundle_uncompressed_size(p), u.bundle_uncompressed_size(q)]))`);
  assert.deepEqual(out, [150, null]);
});

tu("data.unity3d is read in place: inner files from the directory, only the blocks they cover, textures skipped", () => {
  // Two LZ4HC blocks, Unity 2021.3 header (v7 alignment + BlockInfoNeedPaddingAtStart), an inner file spanning both.
  const out = py(`import struct, os, tempfile, unity_common as u
from UnityPy.helpers.CompressionHelper import compress_lz4
Z = bytes(1)
payload = bytes(range(256)) * 1200                                        # 307 200 bytes unpacked
b1, b2 = payload[:131072], payload[131072:]
c1, c2 = compress_lz4(b1), compress_lz4(b2)
nodes = [(0, 1000, 4, "globalgamemanagers.assets"), (1000, 200000, 4, "level0"), (201000, 106200, 0, "sharedassets0.assets.resS")]
info = bytes(16) + struct.pack(">i", 2) + struct.pack(">IIH", len(b1), len(c1), 3) + struct.pack(">IIH", len(b2), len(c2), 3)
info += struct.pack(">i", len(nodes)) + b"".join(struct.pack(">qqI", o, s, f) + n.encode() + Z for o, s, f, n in nodes)
head = b"UnityFS" + Z + struct.pack(">I", 7) + b"5.x.x" + Z + b"2021.3.5f1" + Z
head += struct.pack(">qIII", 0, len(info), len(info), 0x40 | 0x200)
pad = lambda b: b + bytes((16 - len(b) % 16) % 16)
p = os.path.join(tempfile.mkdtemp(), "data.unity3d")
open(p, "wb").write(pad(pad(head) + info) + c1 + c2)
lay = u.unity_fs_layout(p); f = u.UnityFSFile(p, lay)
units, inplace, whole = u.asset_units([p])
print(json.dumps([u.bundle_uncompressed_size(p), [n[0] for n in u.unity_fs_text_nodes(lay)],
                  bytes(f.read(1000, 200000)) == payload[1000:201000], bytes(f.read(*f.node("LEVEL0"))) == payload[1000:201000],
                  [x[1:] for x in units], len(inplace), whole]))`);
  assert.deepEqual(out, [307200, ["globalgamemanagers.assets", "level0"], true, true,
    [["globalgamemanagers.assets", 1000], ["level0", 200000]], 1, []]);
});
