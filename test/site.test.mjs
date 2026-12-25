// The project page (roadmap F4): the list fills the template — every placeholder, the three levels of evidence, numbers in
// Ukrainian, HTML in a name escaped — and the real list and template render and keep the list's own rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { renderSite } from "../scripts/site.mjs";
import { SOURCE_URL } from "../src/server/update.mjs";
import { ROOT } from "../src/root.mjs";

const TPL = "<p>{{VERSION}} · {{RELEASED}} · {{UPDATED}} · {{SEEN_COUNT}} · {{INSTALLED_COUNT}} · {{FOUND_COUNT}}</p><table><!--SEEN--></table><table><!--INSTALLED--></table><ul><!--FOUND--></ul><ul><!--UNSUPPORTED--></ul>";
const LIST = {
  updated: "2026-12-25", release: "0.9.0", releaseDate: "2026-10-10",
  seen: [
    { name: "Windblown", engine: "Unity 6", lines: 7474, translated: 7474, text: "translation", note: "" },
    { name: "Haste", engine: "Unity 6 · Mono", lines: 7008, translated: 200, text: "translation", note: "Меню українською" },
    { name: "A <b>bad</b> & $& name", engine: "Godot 4", lines: 10, translated: 10, text: "test", note: "" },
  ],
  installed: [{ name: "Stray", engine: "Unreal", lines: 1957, translated: 0, note: "" }],
  found: [{ name: "GTFO", engine: "Unity", lines: 1496 }],
  unsupported: [{ name: "Alice", engine: "Unreal Engine 3", why: "старий формат", checked: "2026-07-14" }],
};

test("rows, how much is translated, numbers and escaping", () => {
  const html = renderSite(TPL, LIST);
  assert.match(html, /<p>0\.9\.0 · 10 жовтня 2026 р\. · 25 грудня 2026 р\. · 3 · 1 · 1<\/p>/);
  assert.match(html, /Windblown<span class="eng">Unity 6<\/span><\/td><td class="num">7\s474<\/td><td><span class="st ok">увесь текст<\/span>/);
  assert.match(html, /<span class="st wait">200 з 7\s008<\/span>/);
  assert.match(html, /A &lt;b&gt;bad&lt;\/b&gt; &amp; \$&amp; name/);
  assert.equal((html.match(/перевірочний текст/g) || []).length, 2, "a check text and nothing translated are never shown as a translation");
  assert.match(html, /<li><b>GTFO<\/b> <span>Unity · 1\s496<\/span><\/li>/);
  assert.match(html, /<li><b>Alice<\/b> \(Unreal Engine 3\): старий формат\. <span class="when">Перевірено: липень 2026<\/span><\/li>/);
});

test("a «new code» mark goes when the released build has caught up, and its row with the last mark", () => {
  const tpl = `${TPL}<!--IF-NEWER-->\n<dt>older</dt>\n<!--/IF-NEWER-->\n<h3>A<span class="new" data-since="0.9.3">new</span></h3><h3>B<span class="new" data-since="0.10.0">new</span></h3>`;
  const at = (release) => renderSite(tpl, { ...LIST, release });
  assert.match(at("0.9.0"), /<dt>older<\/dt>\n<h3>A<span class="new">new<\/span><\/h3><h3>B<span class="new">new<\/span>/);
  assert.match(at("0.9.3"), /<dt>older<\/dt>\n<h3>A<\/h3><h3>B<span class="new">new<\/span>/);
  assert.doesNotMatch(at("0.10.0"), /older|class="new"|NEWER/);
});

test("a placeholder left in the page is an error", () => {
  assert.throws(() => renderSite(TPL + "{{TYPO}}", LIST), /placeholder/);
});

test("the real template and list render; the list keeps its own rules", () => {
  const tpl = fs.readFileSync(path.join(ROOT, "site", "index.html"), "utf8");
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "verified-games.json"), "utf8"));
  const html = renderSite(tpl, list);
  assert.ok(html.includes(`${SOURCE_URL}/releases`) && html.includes(`${SOURCE_URL}/issues/new`), "the links lead to the public repository");
  const rows = [...list.seen, ...list.installed, ...list.found];
  assert.ok(list.seen.length && list.installed.length && list.found.length);
  for (const g of rows) assert.ok(g.name && g.engine && Number.isFinite(g.lines), `incomplete entry: ${JSON.stringify(g)}`);
  for (const g of [...list.seen, ...list.installed]) {
    assert.ok(g.note && Number.isFinite(g.translated) && g.translated <= g.lines, `${g.name}: what is translated, and a note`);
    assert.ok(!/росій|russian/i.test(g.note), `${g.name}: the note talks about Russian`);
  }
  for (const g of list.seen) {
    assert.ok(["translation", "test"].includes(g.text), `${g.name}: a translation or a check text`);
    assert.ok(g.text === "translation" ? g.translated > 0 : g.translated === 0, `${g.name}: a check text counts as nothing translated`);
  }
  for (const u of list.unsupported) assert.match(u.checked, /^\d{4}-\d\d-\d\d$/, `${u.name}: when it was checked`);
  const names = [...rows, ...list.unsupported].map((g) => g.name);
  assert.equal(new Set(names).size, names.length, "a game stands in one list only");
  for (const n of list.hasUkrainian) assert.ok(!names.includes(n), `${n} has an official Ukrainian: not on the page`);
  for (const f of fs.readdirSync(path.join(ROOT, "site", "fonts")).filter((n) => n.endsWith(".woff2"))) assert.ok(html.includes(`fonts/${f}`), f);
});
