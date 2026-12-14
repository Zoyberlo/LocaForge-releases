// Fungus reader + generic "string + field path" extraction (tools/extract_unity.py). Shapes and values are real:
// A Space for the Unbound (Fungus SpaceSay / SpaceDialogMenu, quest + item data), Firewatch, Nine Sols, Chained Echoes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PY, UNITYPY, py } from "./_python.mjs";

const t = PY ? test : test.skip;
const tu = UNITYPY ? test : test.skip;      // the layout check reads through UnityPy

t("Fungus commands are recognized by layout — custom Say/Menu subclasses too — and keyed by their string ids", () => {
  const say = ["m_GameObject", "m_Enabled", "m_Script", "m_Name", "itemId", "indentLevel", "storyText", "description", "character", "portrait"];
  const menu = ["m_Script", "itemId", "indentLevel", "spaceCharacter", "text", "description", "targetBlock", "hideIfVisited"];
  const call = ["m_Script", "itemId", "indentLevel", "targetBlock", "description", "callMode"];
  const character = ["m_Script", "m_Name", "nameText", "nameColor", "soundEffect", "portraits", "description"];
  const out = py(`import extract_unity as x
say = {"itemId": 595, "storyText": "It's a prophecy. One that tells of the fate of this world... "}
print(json.dumps([[x.fungus_kind(n) for n in ${JSON.stringify([say, menu, call, character, ["m_text", "m_fontAsset"]])}],
                  x.fungus_line("say", say, "Chapter3", ""), x.fungus_line("say", say, "Chapter3", "Raya"),
                  x.fungus_line("menu", {"itemId": 900, "text": "I'm going now."}, "Chapter5"),
                  x.fungus_line("say", {"itemId": 1, "storyText": "..."}, "F")]))`);
  assert.deepEqual(out, [["say", "menu", "command", "character", null],
    ["SAY.Chapter3.595.", "It's a prophecy. One that tells of the fate of this world... "],
    ["SAY.Chapter3.595.Raya", "It's a prophecy. One that tells of the fate of this world... "],
    ["MENU.Chapter5.900", "I'm going now."], null]);
});

t("walk_strings: every string leaf with its field path; arrays as [], JSON kept in a string walked as @json", () => {
  const graph = JSON.stringify({ nodes: [{ $type: "NodeCanvas.DialogueTrees.StatementNode", statement: { _text: "Hello there, traveler." } }] });
  const out = py(`import extract_unity as x
tt = {"m_GameObject": {"m_FileID": 0, "m_PathID": 7}, "m_Script": {"m_FileID": 1, "m_PathID": 9}, "m_Name": "",
      "objectiveText": "Find Raya.", "steps": [{"hint": "Look under the bridge."}, {"hint": ""}],
      "_serializedGraph": ${JSON.stringify(graph)}, "count": 3}
out = []; x.walk_strings(tt, "QuestData", out)
print(json.dumps(out))`);
  assert.deepEqual(out, [["QuestData.objectiveText", "Find Raya."], ["QuestData.steps[].hint", "Look under the bridge."],
    ["QuestData._serializedGraph@json.nodes[].$type", "NodeCanvas.DialogueTrees.StatementNode"],
    ["QuestData._serializedGraph@json.nodes[].statement._text", "Hello there, traveler."]]);
});

t("DEF-128: an array level ordered by language (Cuphead's translations[i]) — its source place keeps, the others drop", () => {
  // Cuphead's Localization: m_TranslationElements[].translations[12].text, English at 0 (the word guess alone kept
  // 2 224 of its other languages' lines). Also an OUTER level ordered by language (byLanguage[lang].strings[]).
  const out = py(`import extract_unity as x
nouns = ["cat", "dog", "house", "king", "door", "road", "tree", "ship", "bell", "coin", "shop", "boss", "plane", "river",
         "tower", "bridge", "garden", "castle", "forest", "island", "village", "window", "mirror", "candle", "hammer"]
row = lambda n: [f"The {n} is over there.", f"Le {n} est avec nous.", f"Der {n} ist nicht hier.", f"Nie ma {n} tutaj, ale jest dom."]
def seen_of(tt):
    out = []; x.walk_strings(tt, "Localization", out, ())
    s = {}
    for p, v, i in out: s.setdefault(v, set()).add(i)
    return out, s
cup = {"m_TranslationElements": [{"key": n, "translations": [{"text": t} for t in row(n)]} for n in nouns]
                                + [{"key": "m", "translations": [{"text": "Mausoleum"}, {"text": "Mausolée"}, {"text": "Mausoleum"}, {"text": "Mauzoleum"}]}]}
walked, seen = seen_of(cup)
pl = x.list_languages(seen, "en")
outer = {"byLanguage": [{"strings": [row(n)[k] for n in nouns]} for k in range(4)]}
few = {"m_TranslationElements": [{"translations": [{"text": t} for t in row(n)]} for n in nouns[:10]]}
one = {"lines": [f"The {n} is over there." for n in nouns]}
v = lambda t: x.position_verdict(pl, seen.get(t), "en", t)
zh = "同步状态故障。"
print(json.dumps([walked[:2], [pl[0], sorted(pl[1].items())],
                  [v("The cat is over there."), v("Le cat est avec nous."), v("Mausoleum"), v("Mauzoleum"), v("unseen")],
                  x.list_languages(seen_of(outer)[1], "en"), x.list_languages(seen_of(few)[1], "en"),
                  x.list_languages(seen_of(one)[1], "en"), x.list_languages(seen, "fr")[0],
                  [x.position_verdict(pl, {(5, 0)}, "en", zh), x.position_verdict((1, {0: "zh", 1: "en"}), {(5, 0)}, "zh", zh)]]))`);
  assert.deepEqual(out[0], [["Localization.m_TranslationElements[].key", "cat", [0]],
    ["Localization.m_TranslationElements[].translations[].text", "The cat is over there.", [0, 0]]]);
  assert.deepEqual(out[1], [1, [[0, "en"], [1, "fr"], [2, "de"], [3, "pl"]]]);
  // the source place keeps whatever the word guess says ("Mausoleum" is at English 0 — and German 2), another's drops
  assert.deepEqual(out[2], [true, false, true, false, null]);
  assert.deepEqual(out[3], [0, { 0: "en", 1: "fr", 2: "de", 3: "pl" }]);   // the outer level
  assert.equal(out[4], null);      // 10 terms: too few to call a place a language — the word guess decides
  assert.equal(out[5], null);      // one language: no other language owns a place
  assert.equal(out[6], 1);         // a French source keeps the French place
  // another script in an English slot (SANABI: 15 Chinese lines) goes to the word guess; a Chinese source keeps it
  assert.deepEqual(out[7], [null, true]);
});

t("field paths: sentences or a text-named field decide; word-like designer data is a candidate or nothing", () => {
  const cases = [   // [path, values seen, translatable, distinct texts] — real statistics, trimmed samples
    ["SpaceSay.storyText", 10348, 9729, ["Where are you going?", "It's a prophecy. One that tells of the fate of this world...",
      "My baby girl... You're awake!", "Nirmala! Oh, Nirmala...", "Huh?"]],                        // 95% sentences in the game
    ["FinalCutsceneEnd.fungusMessage", 2, 2, ["Hide", "Show"]],                                     // an event name, not a label
    ["QuestData.objectiveText", 66, 66, ["Find Raya.", "Buy cat food and feed the cat.", "Find a rope to climb the wall."]],
    ["vgQuest.displayText", 43, 43, ["Follow wave receiver", "Enter the lookout tower", "Answer Delilah"]],
    ["Fungus.PlayAnimation.stateName", 3531, 1773, ["idle", "walk", "talk", "angry"]],
    ["Fungus.Comment.commentText", 1101, 967, ["once", "again", "else", "check door"]],
    ["Rewired.Data.Mapping.HardwareJoystickMap.controllerName", 167, 157, ["Logitech F310", "Zhidong N", "Sony DualShock 4"]],
    ["CollectibleItem.m_Name", 25, 20, ["Artsy Cola", "Classic Koala Kola", "Coconut Pandan Syrup"]],
    ["Events.conversation", 2274, 154, ["Examples/Craft Test", "Sequences/Cracked Wall", "Sequences/Tablets"]],
    ["GameResources.LocalizationStringResource._stringsByLanguage[].strings[]", 72000, 39563,           // Skul: all languages
      ["\"They\" have never been wrong. We all believe in you.", "... All of them are despicable.", "Korean", "*Pant* It cannot be…!"]],
  ];
  const out = py(`import extract_unity as x
print(json.dumps([x.field_path_status(p, v, n, ts) for p, v, n, ts in ${JSON.stringify(cases)}]))`);
  assert.deepEqual(out, ["auto", null, "auto", "auto", "candidate", "candidate", "candidate", "candidate", null, "auto"]);
});

t("an object's name declares its language by suffix or as the whole name (Yarn Spinner's \"en\" / \"pt-BR\")", () => {
  const names = ["RomayaTotemsIsland_IT", "Menu_en", "Strings (fr)", "Map_zhCN", "Default (en)", "en", "ja", "pt-BR",
    "zh_Hans", "Door", "LocCategory", "QuestLog"];
  const out = py(`import extract_unity as x
print(json.dumps([x.name_lang(n) for n in ${JSON.stringify(names)}]))`);
  assert.deepEqual(out, ["it", "en", "fr", "zh", "en", "en", "ja", "pt", "zh", null, null, null]);
});

tu("a generated layout is checked against the object's bytes before UnityPyBoost reads it (garbage counts → GBs)", () => {
  // MonoBehaviour base + string m_Name + vector<string> lines — the shapes TypeTreeGenerator emits (string = Array of char)
  const out = py(`import struct, unity_common as u
rows = [(0, "Base", "Base", 0), (1, "PPtr<GameObject>", "m_GameObject", 0x4000), (2, "int", "m_FileID", 0), (2, "SInt64", "m_PathID", 0),
        (1, "UInt8", "m_Enabled", 0x4000), (1, "string", "m_Name", 0x4000), (2, "Array", "Array", 0x4000), (3, "int", "size", 0),
        (3, "char", "data", 0), (1, "vector", "lines", 0), (2, "Array", "Array", 0), (3, "int", "size", 0), (3, "string", "data", 0),
        (4, "Array", "Array", 0x4000), (5, "int", "size", 0), (5, "char", "data", 0)]
node = u.node_from_rows(rows)
def s(t): b = t.encode(); return struct.pack("<i", len(b)) + b + bytes((4 - len(b) % 4) % 4)
head = struct.pack("<iq", 0, 7) + bytes([1, 0, 0, 0]) + s("Npc")
good = head + struct.pack("<i", 2) + s("Hi") + s("Yo!")
garbage = head + struct.pack("<i", 1000000) + s("Hi")
print(json.dumps([u.layout_fits(node, good), u.layout_fits(node, good + bytes(12)), u.layout_fits(node, garbage),
                  u.layout_fits(node, good[:-3]), u.layout_fits(node, head + struct.pack("<i", -1))]))`);
  assert.deepEqual(out, [true, true, false, false, false]);   // trailing bytes = a subclass' extra fields: still fits
});
