// Blocks of a game's text (roadmap B10): interface, dialogue, items & abilities, quests, tutorial, names & places, other.
// A line's block comes from what the game itself says, in this order:
//   1. the translator's rules for the game (one line, a whole container, every container named like one with any number
//      in place of its numbers — CODE VEIN II's 672 tables STBL_e##### at once) — they win over everything; then a game
//      description's defaults for its containers or groups (a plugin, D1 — `effectiveRules`);
//   2. the line itself: a speaker → dialogue; LocaForge's "UI text" group (Unity UI components) → interface;
//   3. the developer's name of the container holding it — an Unreal string table / namespace, an I2 category, a Unity
//      field path's class, else the group (file) — read as words ("ST_Journal_Quests" → journal, quest);
//   4. the line's key, read the same way;
//   5. a guess from the text's shape ("Name: text" → dialogue, a short label → interface), marked `by: "guess"`.
// A group LocaForge named itself (OWN_GROUPS) and a key that is the text itself say nothing: those lines are guessed.
// Pure (no Node imports): the server (progress per block) and the editor (@core) share it.
import { isElementId } from "./keys.mjs";

export const BLOCKS = ["ui", "dialogue", "items", "quests", "tutorial", "names", "other"];

// Groups LocaForge names itself, not the game. The raw scan sorts strings by their SHAPE into "Dialogue & sentences",
// "Phrases" and "Words & UI"; next to real loc data, its rest is "Other text (heuristic)" (tools/extract_unity.py). A
// runtime capture is "_captured" (routes.mjs). Read as the developer's names, they sent all 2 640 sentences of Blue
// Prince's raw scan to dialogue "from the name", not even marked as a guess.
export const OWN_GROUPS = new Set(["Dialogue & sentences", "Phrases", "Words & UI", "Other text (heuristic)", "_captured"]);
const RAW_KEY = /^raw_[A-Za-z]{3}_\d+$/;   // an old raw scan's positional key (raw_Dia_120)

// Words in a container or key name → a block. Checked in this order, so "InventoryItems" is items (not interface),
// "AdHocStory.Characters" names (not dialogue), "ST_101StoryNotifications" dialogue (not interface). Words only, not
// substrings: "Pause" is interface, "Shadows" isn't "ui".
const WORDS = [
  ["other", ["credit", "achievement", "trophy", "legal", "eula", "copyright", "license", "licence", "patchnote", "changelog"]],
  ["tutorial", ["tutorial", "hint", "tip", "help", "onboarding", "ftue", "howto", "lesson"]],
  ["quests", ["quest", "sidequest", "journal", "diary", "task", "objective", "mission", "goal", "bounty"]],
  ["items", ["item", "weapon", "armor", "armour", "recipe", "craft", "crafting", "enchantment", "enchant", "rune", "power",
    "skill", "ability", "blessing", "perk", "equipment", "gear", "loot", "consumable", "spell", "upgrade", "trinket", "relic",
    "card", "talent", "artifact", "potion", "article", "buff", "debuff"]],
  ["names", ["monster", "enemy", "boss", "character", "actor", "location", "place", "region", "dungeon", "area", "zone",
    "map", "creature", "bestiary", "faction", "biome"]],
  ["dialogue", ["dialog", "dialogue", "conversation", "conv", "voice", "voiceline", "bark", "talk", "speech", "interaction",
    "story", "encounter", "cutscene", "subtitle", "cinematic", "line", "chat", "scene", "chapter", "cev", "gev", "pev",
    "say", "narration", "narrator", "monologue", "lore"]],
  ["ui", ["ui", "gui", "hud", "menu", "setting", "option", "pause", "save", "load", "loading", "button", "consent", "control",
    "keybind", "keybinding", "popup", "notification", "titlescreen", "mainmenu", "prompt", "tooltip", "lobby", "inventory",
    "shop", "store", "screen", "window", "panel", "widget", "label", "input", "graphic", "audio", "video", "display",
    "accessibility", "language", "interface", "system"]],
];
const WORD_BLOCK = new Map();
for (const [block, words] of WORDS) for (const w of words) if (!WORD_BLOCK.has(w)) WORD_BLOCK.set(w, block);
const ORDER = new Map(WORDS.map(([b], i) => [b, i]));

/** A name's words, lower case and singular: "ST_Journal_Quests" → [st, journal, quest]; "InventoryItems" →
 *  [inventory, item]; "UI2" → [ui]. "Windows" is the platform (WindowsGame.locres, WindowsNoEditor), not a UI window:
 *  CODE VEIN II's target name sent 14 896 lines of every kind to interface. */
export function wordsOf(name) {
  const words = String(name ?? "")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().split(/[^a-z]+/).filter(Boolean)
    .map((w) => (w === "windows" ? w : singular(w)));
  return words.filter((w, i) => !(w === "item" && words[i - 1] === "menu"));   // a "menu item" is interface (Echoes)
}
function singular(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";              // enemies → enemy
  if (w.length > 4 && /(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);            // bosses → boss
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1); // quests → quest
  return w;
}

/** The block a name points to (the earliest in WORDS among its words), or null. */
export function blockOfName(name) {
  let best = null;
  for (const w of wordsOf(name)) {
    const b = WORD_BLOCK.get(w);
    if (b && (best == null || ORDER.get(b) < ORDER.get(best))) best = b;
  }
  return best;
}

/** Where a line lives as the developer named it: an Unreal string table / namespace (`ns::key`), an I2 category
 *  (`Category/term`), a Unity field path's class (`QuestData.objectiveText`), else its group. */
export function containerOf(file, e) {
  const k = String(e?.key ?? "");
  const ns = k.indexOf("::");
  if (ns > 0) return k.slice(0, ns);
  if (!k.startsWith("txt_") && !isText(k, e?.source) && /^[^/\s]+\/[^/]/.test(k)) return k.slice(0, k.indexOf("/"));   // "On/Off" is a text key
  const ctx = String(e?.ctx ?? "");
  if (/^[A-Z]\w*\.\w/.test(ctx) && !/^(SAY|MENU)\./.test(ctx)) return ctx.slice(0, ctx.indexOf("."));
  return String(file ?? "");
}

const SPEAKER_PREFIX = /^[\p{Lu}{][^:\n]{0,40}:\s+\S/u;   // "Girl: Rumored…", "{Rep_PartnerName_IOM}: Hey…"
const SENTENCE_END = /[.!?…。！？]["”»)\]]*$/u;

/** A container's name with every number as "#" ("STBL_e10061" → "STBL_e#") — what the tables like it share; null for
 *  a name without a number. */
export function patternOf(name) {
  const s = String(name ?? "");
  return /\d/.test(s) ? s.replace(/\d+/g, "#") : null;
}

/** A line's block → { block, by }: by = "line" | "container" | "pattern" (a rule of the translator's), "described" (a
 *  game description's default), "speaker", "ui-text", "name" (the container's name), "key", "guess". `rules` = the
 *  translator's { containers: { name: block }, lines: { "file\0key": block }, patterns: { "STBL_e#": block } } and a
 *  description's `defaults: { container or group: block }` (effectiveRules). */
export function blockOf(file, e, rules = {}) {
  const line = rules.lines?.[`${file}\u0000${e?.key}`];
  if (BLOCKS.includes(line)) return { block: line, by: "line" };
  const container = containerOf(file, e);
  const ruled = rules.containers?.[container] ?? rules.containers?.[file];
  if (BLOCKS.includes(ruled)) return { block: ruled, by: "container" };
  const pattern = patternOf(container), patterned = pattern ? rules.patterns?.[pattern] : null;
  if (BLOCKS.includes(patterned)) return { block: patterned, by: "pattern" };
  const described = rules.defaults?.[container] ?? rules.defaults?.[file];
  if (BLOCKS.includes(described)) return { block: described, by: "described" };
  if (e?.speaker) return { block: "dialogue", by: "speaker" };
  if (file === "UI text") return { block: "ui", by: "ui-text" };
  if (/^(SAY|MENU)\./.test(String(e?.ctx ?? ""))) return { block: "dialogue", by: "speaker" };   // Fungus say / choice
  const nameOf = (n) => (OWN_GROUPS.has(n) ? null : blockOfName(n));
  const named = nameOf(container) ?? (container !== file ? nameOf(file) : null);
  if (named) return { block: named, by: "name" };
  const keyed = blockOfName(ownKey(e?.key, container, e?.source));
  if (keyed) return { block: keyed, by: "key" };
  return { block: guess(String(e?.source ?? "")), by: "guess" };
}

/** Is this key the line's text itself (Until Then's Godot CSV, a runtime capture)? */
function isText(key, source) {
  return key.trim().toLowerCase() === String(source ?? "").trim().toLowerCase();
}

// The key without its container ("ST_UI::Back" → "Back", "Global/backToMainMenu" → "backToMainMenu"). A text key
// (txt_ + a hash), an old raw scan's positional key, a key that is the text itself (Godot: "QUIT TO MAIN MENU",
// Until Then's "Chats" — a menu tab, not dialogue) and a compiled Godot translation's element id (`#slot:hash`, a line
// whose key name wasn't recovered — ./keys.mjs) say nothing — reading their words would be a guess, not what the
// developer said.
function ownKey(key, container, source) {
  const k = String(key ?? "");
  if (k.startsWith("txt_") || RAW_KEY.test(k) || /\s/.test(k) || isText(k, source) || isElementId(k)) return "";
  if (container && k.startsWith(container + "::")) return k.slice(container.length + 2);
  if (container && k.startsWith(container + "/")) return k.slice(container.length + 1);
  return k;
}

// The text's shape, when the game said nothing: a name and a colon before a sentence → dialogue ("Girl: Rumored
// monster hideouts…", not "Volume: 50%"); a short label (three words at most, no sentence end) → interface; anything
// else → other. Only tokens with a letter are words: "Controls - Next Page" is a three-word label.
function guess(text) {
  const t = text.trim();
  if (SPEAKER_PREFIX.test(t) && t.slice(t.indexOf(":") + 1).trim().split(/\s+/).length >= 3) return "dialogue";
  const words = t.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
  if (t && words <= 3 && t.length <= 40 && !SENTENCE_END.test(t)) return "ui";
  return "other";
}

/** Every line of a project → Map("file\0key" → { block, by }). */
export function classify(files, rules = {}) {
  const out = new Map();
  for (const f of files || []) for (const e of f.entries || []) out.set(`${f.file}\u0000${e.key}`, blockOf(f.file, e, rules));
  return out;
}

/** The rules in effect: the translator's own (a line, a container, a pattern) and, under all of them, a description's
 *  defaults (a plugin, D1). Kept apart, not merged: a description's table must not beat the translator's pattern. */
export function effectiveRules(defaults, own) {
  return { containers: { ...(own?.containers || {}) }, lines: { ...(own?.lines || {}) }, patterns: { ...(own?.patterns || {}) },
    defaults: { ...(defaults && typeof defaults === "object" && !Array.isArray(defaults) ? defaults : {}) } };
}
