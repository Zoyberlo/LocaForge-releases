// A group's name as the interface shows it. The groups LocaForge names itself — the raw scan sorts strings by their
// shape (tools/extract_unity.py), the Unity UI components' text, a runtime capture — are shown in the interface
// language with honest names: "Words & UI" held 42 single words like "Autodesk.Fbx" while Blue Prince's menu labels
// sat in "Phrases" (the author's report, 2026-10-09). A game's own groups (tables, files, categories) stay as the game
// has them. Only the label changes: a line is (group, key), so the stored name stays. The raw scan's groups are also
// `OWN_GROUPS` in src/translate/blocks.mjs, where they never decide a block.
import { derived } from "svelte/store";
import { t } from "./i18n.js";

const OWN = {
  "Dialogue & sentences": "grp.sentences",
  "Phrases": "grp.phrases",
  "Words & UI": "grp.words",
  "Other text (heuristic)": "grp.other",
  "_captured": "grp.captured",
  "UI text": "grp.uiText",
};

/** `$groupName(file)` → the label for a group name (a store, so it follows the interface language). */
export const groupName = derived(t, ($t) => (name) => (Object.hasOwn(OWN, name) ? $t(OWN[name]) : name));
