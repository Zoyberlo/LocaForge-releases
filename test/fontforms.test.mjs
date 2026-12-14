// A font's Ukrainian letter forms (DEF-269, 2026-12-14): src/fonts/forms.mjs reads, from a font's GSUB, the glyph each
// Cyrillic character gets in Ukrainian (`locl` of the first of UKR / BEL / RUS the font has — Sofia Sans, Windblown's
// text font, draws Bulgarian forms by default and files the standard ones under RUS alone); src/install/locale.mjs
// writes them as forms.tsv for the IL2CPP plugin and reads the file back.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ttf } from "./_ttf.mjs";
import { loclMap, fontForms, fallbackFamily, UK_FORM_LANGS, FORM_LETTERS } from "../src/fonts/forms.mjs";
import { formsText, parseFormsText, stageLocalePluginIl2cpp, readBackLocale, localeGroups, LOCALE_FORMS } from "../src/install/locale.mjs";
import { fontCoverage } from "../src/fonts/sfnt.mjs";

const temps = [];
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temps.push(d); return d; };
const put = (dir, rel, data = "") => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };

const u16 = (...n) => { const b = Buffer.alloc(n.length * 2); n.forEach((v, i) => b.writeUInt16BE(v & 0xffff, i * 2)); return b; };
const tag = (t) => Buffer.from(t, "latin1");
/** A list of [header, items] laid out as OpenType does: the header's offsets (u16, at `at`) point past it. */
function list(head, items, at) {
  const out = [head]; let off = head.length;
  items.forEach((it, i) => { head.writeUInt16BE(off, at(i)); out.push(it); off += it.length; });
  return Buffer.concat(out);
}
/** Single substitution format 2 (glyph → glyph) with a format 1 coverage. */
function single(map) {
  const from = [...map.keys()].sort((a, b) => a - b);
  const head = Buffer.concat([u16(2, 0, from.length), u16(...from.map((g) => map.get(g)))]);
  const cov = u16(1, from.length, ...from);
  head.writeUInt16BE(head.length, 2);
  return Buffer.concat([head, cov]);
}
/** A GSUB: script `cyrl` with the language systems `langs` ({tag: [lookup index…]}, each through a `locl` feature of
 *  its own; a tag with [] = a language system with no locl), the lookups single substitutions (`ext`: through an
 *  extension, type 7). */
function gsub(langs, lookups, { ext = [] } = {}) {
  const tags = Object.keys(langs);
  const langSys = tags.map((t, i) => u16(0, 0xffff, langs[t].length ? 1 : 0, ...(langs[t].length ? [i] : [])));
  const script = list(Buffer.concat([u16(0, tags.length), ...tags.map((t) => Buffer.concat([tag(t), u16(0)]))]), langSys, (i) => 4 + i * 6 + 4);
  const scriptList = list(Buffer.concat([u16(1), tag("cyrl"), u16(0)]), [script], () => 6);
  const features = tags.map((t) => u16(0, langs[t].length, ...langs[t]));
  const featureList = list(Buffer.concat([u16(tags.length), ...tags.map(() => Buffer.concat([tag("locl"), u16(0)]))]), features, (i) => 2 + i * 6 + 4);
  const lk = lookups.map((m, i) => {
    const sub = single(m);
    if (!ext.includes(i)) return list(u16(1, 0, 1, 0), [sub], () => 6);
    const e = Buffer.concat([u16(1, 1), Buffer.alloc(4)]); e.writeUInt32BE(8, 4);
    return list(u16(7, 0, 1, 0), [Buffer.concat([e, sub])], () => 6);
  });
  const lookupList = list(u16(lookups.length, ...lookups.map(() => 0)), lk, (i) => 2 + i * 2);
  return list(Buffer.concat([u16(1, 0), u16(0, 0, 0)]), [scriptList, featureList, lookupList], (i) => 4 + i * 2);
}

// cmap: A=1, д (0x434)=2, т (0x442)=3, ґ (0x491)=4
const CPS = [0x41, 0x434, 0x442, 0x491];
const font = (g, o = {}) => ttf(CPS, { family: "Form Sans", style: "Light", extra: [["GSUB", g]], ...o });

test("Ukrainian forms: RUS's locl when the font has no UKR (Sofia Sans), through an extension lookup too", () => {
  const f = font(gsub({ "RUS ": [0, 1] }, [new Map([[2, 10], [3, 11]]), new Map([[4, 12]])], { ext: [1] }));
  assert.equal(fontCoverage(f).family, "Form Sans", "still a font the other readers read");
  const ff = fontForms(f);
  assert.deepEqual(ff, { family: "Form Sans", style: "Light", lang: "RUS", forms: [[0x491, 4, 12], [0x434, 2, 10], [0x442, 3, 11]] },
    "in the Ukrainian alphabet's order (ґ after г)");
  assert.deepEqual(UK_FORM_LANGS, ["UKR ", "BEL ", "RUS "]);
});

test("Ukrainian forms: only the letters Ukrainian writes — a form of ы or Љ is never drawn into the game's atlas", () => {
  // cmap: A=1, Љ (0x409)=2, д=3, ы (0x44B)=4
  const f = ttf([0x41, 0x409, 0x434, 0x44b], { extra: [["GSUB", gsub({ "RUS ": [0] }, [new Map([[2, 20], [3, 21], [4, 22]])])]] });
  assert.deepEqual(fontForms(f).forms, [[0x434, 3, 21]]);
  assert.equal(FORM_LETTERS.length, 66, "33 letters, both cases");
});

test("Ukrainian forms: UKR first — and a UKR with no locl means the default forms, whatever RUS says", () => {
  const both = font(gsub({ "UKR ": [1], "RUS ": [0] }, [new Map([[2, 10], [3, 11]]), new Map([[2, 20]])]));
  assert.deepEqual(fontForms(both).forms, [[0x434, 2, 20]]);
  assert.equal(fontForms(both).lang, "UKR");
  const plain = font(gsub({ "UKR ": [], "RUS ": [0] }, [new Map([[2, 10]])]));
  assert.deepEqual(fontForms(plain), { family: "Form Sans", style: "Light", lang: "UKR", forms: [] });
  const bgOnly = font(gsub({ "BGR ": [0] }, [new Map([[2, 10]])]));
  assert.deepEqual(fontForms(bgOnly).forms, [], "never Bulgarian's (or Serbian's) forms");
  assert.equal(fontForms(bgOnly).lang, null);
});

test("Ukrainian forms: lookups compose in the lookup list's order; no GSUB / a damaged one → none, never a throw", () => {
  const chain = font(gsub({ "RUS ": [0, 1] }, [new Map([[2, 10]]), new Map([[10, 30]])]));
  assert.deepEqual(fontForms(chain).forms, [[0x434, 2, 30]]);
  assert.deepEqual(fontForms(ttf(CPS)).forms, []);
  const bad = font(Buffer.from([0, 1, 0, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
  assert.deepEqual(fontForms(bad).forms, []);
  assert.equal(loclMap(bad).size, 0);
  assert.equal(fontForms(Buffer.from("not a font")), null);
});

test("forms.tsv: written and read back as the plugin reads it; a file cut short refused", () => {
  const faces = [{ family: "Sofia\tSans", style: "Regular", lang: "RUS", forms: [[1076, 427, 477], [1090, 445, 487]] }, { family: "X", style: "Bold", lang: "", forms: [[1169, 426, 476]] }];
  const text = formsText(faces);
  assert.match(text, /^LocaForge\.Forms\t1\nF\tSofia\\tSans\tRegular\tRUS\t1076:427:477,1090:445:487\n/);
  assert.deepEqual(parseFormsText(text), { faces, count: 2, fallback: null });
  const behind = formsText(faces, { fallback: "Sofia\tSans" });
  assert.match(behind, /\nB\tSofia\\tSans\ncount\t2\n$/, "the fallback family before the count, escaped");
  assert.deepEqual(parseFormsText(behind), { faces, count: 2, fallback: "Sofia\tSans" });
  assert.match(parseFormsText(text.replace("count\t2", "count\t3")).error, /incomplete/);
  assert.match(parseFormsText(text.replace(/\ncount\t2\n$/, "\n")).error, /incomplete/);
  assert.match(parseFormsText("LocaForge.Locale\t1\n").error, /not a LocaForge forms file/);
  assert.match(parseFormsText(text.replace("1076:427:477", "1076:x:477")).error, /bad font or form/);
  assert.deepEqual(parseFormsText("LocaForge.Forms\t1\nZ\tnewer\ncount\t0\n"), { faces: [], count: 0, fallback: null }, "a newer key is ignored");
});

test("the fallback family (DEF-271): the family of the forms' faces with the most faces; none without forms", () => {
  const f = (family, style) => ({ family, style, lang: "RUS", forms: [[1076, 1, 2]] });
  assert.equal(fallbackFamily([f("Sofia Sans", "Regular"), f("Other", "Bold"), f("Sofia Sans", "Bold")]), "Sofia Sans");
  assert.equal(fallbackFamily([f("Other", "Regular")]), "Other");
  assert.equal(fallbackFamily([]), null);
});

test("staging: forms.tsv beside the IL2CPP plugin only when a font has forms; the read-back checks it", () => {
  const game = tmp("lf-forms-game-");
  put(game, "GameAssembly.dll", "il2cpp");
  const plugin = put(tmp("lf-forms-built-"), "LocaForge.Locale.IL2CPP.dll", Buffer.concat([Buffer.from("MZ"), Buffer.alloc(126)]));
  const v = { source: "en", locales: ["en"], files: [{ file: "Menu", system: "ul", entries: [{ key: "1", source: "Play", target: "Грати" }] }] };
  const groups = localeGroups(v, "Unity Localization");
  const faces = [{ family: "Sofia Sans", style: "Regular", lang: "RUS", forms: [[1076, 427, 477]] }];
  const stage = tmp("lf-forms-stage-");
  put(stage, "BepInEx/core/BepInEx.Unity.IL2CPP.dll", "bepinex 6");
  const r = stageLocalePluginIl2cpp(stage, { gameDir: game, view: v, groups, dll: plugin, forms: faces });
  assert.equal(r.forms, 1);
  assert.equal(r.fallback, "Sofia Sans", "a font with no Ukrainian letters falls back to the forms' family");
  const written = parseFormsText(fs.readFileSync(path.join(stage, ...LOCALE_FORMS.split("/")), "utf8"));
  assert.deepEqual(written.faces, faces);
  assert.equal(written.fallback, "Sofia Sans");
  assert.deepEqual(readBackLocale(stage, r), { ok: true, lines: 1, dllBytes: 128, forms: 1, fallback: "Sofia Sans" });
  assert.match(readBackLocale(stage, { ...r, fallback: "Other" }).error, /fallback family reads back Sofia Sans, Other was written/);
  fs.writeFileSync(path.join(stage, ...LOCALE_FORMS.split("/")), "LocaForge.Forms\t1\n");
  assert.match(readBackLocale(stage, r).error, /letter forms do not read back/);
  const none = tmp("lf-forms-none-");
  put(none, "BepInEx/core/BepInEx.Unity.IL2CPP.dll", "bepinex 6");
  const r2 = stageLocalePluginIl2cpp(none, { gameDir: game, view: v, groups, dll: plugin });
  assert.equal(r2.forms, undefined);
  assert.equal(r2.fallback, undefined);
  assert.ok(!fs.existsSync(path.join(none, ...LOCALE_FORMS.split("/"))), "no font needs it: no file");
});
