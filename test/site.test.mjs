// The project page (roadmap F4): the list fills the template — every placeholder, both tables, the statuses, numbers in
// Ukrainian, HTML in a name escaped — and the real list and template render.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { renderSite } from "../scripts/site.mjs";
import { ROOT } from "../src/root.mjs";

const TPL = "<p>{{VERSION}} · {{UPDATED}} · {{GAMES_COUNT}} · {{FOUND_COUNT}}</p><table><!--GAMES--></table><table><!--FOUND--></table><ul><!--UNSUPPORTED--></ul>";

test("rows, statuses, numbers and escaping", () => {
  const html = renderSite(TPL, {
    updated: "2026-10-10",
    games: [
      { name: "Haste", engine: "Unity 6 · Mono", lines: 7008, install: "ok", package: "1,4 МБ", inGame: "pending", note: "Меню українською" },
      { name: "A <b>bad</b> & name", engine: "Godot 4", lines: null, install: null, package: null, inGame: "seen", note: "" },
    ],
    found: [{ name: "Stray", engine: "Unreal · Oodle", lines: 1957, system: ".locres (Oodle)", note: "" }],
    unsupported: [{ name: "Borderlands 2", engine: "Unreal Engine 3", why: "текст у файлах .int / .upk" }],
  }, "0.9.0");
  assert.match(html, /<p>0\.9\.0 · 10 жовтня 2026 р\. · 2 · 1<\/p>/);
  assert.match(html, /Haste<span class="eng">Unity 6 · Mono<\/span>/);
  assert.match(html, /<td class="num">7\s008<\/td>/);                 // a Ukrainian thousands separator
  assert.match(html, /<span class="st ok">1,4 МБ<\/span>/);
  assert.match(html, /<span class="st wait">чекає<\/span>/);
  assert.equal((html.match(/<span class="st ok">✓<\/span>/g) || []).length, 2, "install ok + seen in the game");
  assert.match(html, /A &lt;b&gt;bad&lt;\/b&gt; &amp; name/);
  assert.match(html, /<td class="num">—<\/td>/);
  assert.match(html, /Stray<span class="eng">Unreal · Oodle<\/span><\/td><td class="num">1\s957<\/td><td class="note">\.locres \(Oodle\)<\/td>/);
  assert.match(html, /<li><b>Borderlands 2<\/b> \(Unreal Engine 3\) — текст у файлах \.int \/ \.upk<\/li>/);
});

test("a placeholder left in the page is an error", () => {
  assert.throws(() => renderSite(TPL + "{{TYPO}}", { updated: "2026-10-10", games: [] }, "1.0.0"), /placeholder/);
});

test("the real template and list render; the list keeps its own rules", () => {
  const tpl = fs.readFileSync(path.join(ROOT, "site", "index.html"), "utf8");
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "verified-games.json"), "utf8"));
  const html = renderSite(tpl, list, "0.9.0");
  assert.ok(list.games.length > 0 && list.found.length > 0);
  for (const g of list.games) {
    assert.ok(g.name && g.engine && typeof g.note === "string", `incomplete entry: ${JSON.stringify(g)}`);
    assert.ok([null, "ok", "pending"].includes(g.install) && ["seen", "pending"].includes(g.inGame), `status of ${g.name}`);   // "pending until then": never "—"
    assert.ok(!/росій|russian/i.test(g.note), `${g.name}: the note talks about Russian`);
  }
  for (const g of list.found) {
    assert.ok(g.name && g.engine && Number.isFinite(g.lines), `incomplete found entry: ${g.name}`);
    assert.ok(!/росій|russian/i.test(g.note + g.system), `${g.name}: the note talks about Russian`);
  }
  for (const f of fs.readdirSync(path.join(ROOT, "site", "fonts")).filter((n) => n.endsWith(".woff2"))) assert.ok(html.includes(`fonts/${f}`), f);
});
