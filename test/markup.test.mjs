// The game's markup on screen (src/translate/mask.mjs): the editor shows a line's tags / placeholders / escapes as chips
// and tints them in the field (markupSpans / markupParts), and offers the selected line's marks as insert buttons,
// dashed while the translation has one fewer times than the source (marksTally). Real lines from the author's games.
import { test } from "node:test";
import assert from "node:assert/strict";
import { markKind, markupSpans, markupParts, marksTally, maskMarkup } from "../src/translate/mask.mjs";

test("kinds: a value the game fills in, an escape, a tag or command", () => {
  for (const m of ["{0}", "{Name}", "%s", "%1$d", "%PLAYER%"]) assert.equal(markKind(m), "ph", m);
  for (const m of ["\\n", "\\t"]) assert.equal(markKind(m), "esc", m);
  for (const m of ["<size=large>", "</wave>", "</>", "<img id=\"Key\"/>", "[panel=4]", "[d]", "[/b]"]) assert.equal(markKind(m), "tag", m);
});

test("parts: the text cut at its marks, nothing lost; plain words in brackets are not a tag", () => {
  const s = "<size=large>Catch me if you can, <wave>Zlooow-e!</wave></size>";
  const parts = markupParts(s);
  assert.equal(parts.map((p) => p.t).join(""), s);
  assert.deepEqual(parts.filter((p) => p.mk).map((p) => p.t), ["<size=large>", "<wave>", "</wave>", "</size>"]);
  assert.deepEqual(markupParts("[panel=4]That's a research camp from Tormund."), [
    { t: "[panel=4]", mk: "tag" }, { t: "That's a research camp from Tormund." }]);
  assert.deepEqual(markupParts("Press [any key] to continue"), [{ t: "Press [any key] to continue" }]);
  assert.deepEqual(markupParts(""), []);
  // the spans are what the machine translation masks — the same marks
  assert.deepEqual(markupSpans("{Rep_DungeonName_HTE_Anc}: Dance Hall\\n").map((x) => x.m), maskMarkup("{Rep_DungeonName_HTE_Anc}: Dance Hall\\n").marks);
});

test("Until Then's story markup is masked for an engine and shown as chips; the erased words stay text", () => {
  const src = "[:Oh shi][:I forgo]No worries pres[.], finished it[$ play_sound Main] [shake rate=8 level=6]yesterday[/shake]!";
  const m = maskMarkup(src);
  assert.equal(m.text, "{0}Oh shi{1}{2}I forgo{3}No worries pres{4}, finished it{5} {6}yesterday{7}!");
  assert.deepEqual(m.marks, ["[:", "]", "[:", "]", "[.]", "[$ play_sound Main]", "[shake rate=8 level=6]", "[/shake]"]);
  assert.deepEqual(markupParts("[++][..]yeah").map((p) => [p.t, p.mk]), [["[++]", "tag"], ["[..]", "tag"], ["yeah", undefined]]);
  assert.deepEqual(markupParts("[:it's [:fine]okay]").filter((p) => !p.mk).map((p) => p.t), ["it's ", "fine", "okay"]);
});

test("Yarn Spinner's markers are masked and shown as tags, its escaped brackets as escapes", () => {
  const m = maskMarkup("A boat ride sounds great! \\[Increase Relaxation\\]<br>[thought/](Time will advance!)");
  assert.equal(m.text, "A boat ride sounds great! {0}Increase Relaxation{1}{2}{3}(Time will advance!)");
  assert.deepEqual(m.marks.map((x) => [x, markKind(x)]), [["\\[", "esc"], ["\\]", "esc"], ["<br>", "tag"], ["[thought/]", "tag"]]);
});

test("self-closing markers with bare arguments (Windblown's [pause .5/]) are masked; words in brackets are not", () => {
  const m = maskMarkup("[pause .5/]Well[pause 1/], [s]no[/s]. [Topic about the Vortex] [and/or]");
  assert.equal(m.text, "{0}Well{1}, {2}no{3}. [Topic about the Vortex] [and/or]");
  assert.deepEqual(m.marks.map((x) => [x, markKind(x)]), [["[pause .5/]", "tag"], ["[pause 1/]", "tag"], ["[s]", "tag"], ["[/s]", "tag"]]);
});

test("tally: each mark once in the source's order, counted in both; a paired tag counts twice", () => {
  const src = "Algo parecido a los [d]Gólems[d] rondando por la [d]Mazmorra[d], {0}.";
  assert.deepEqual(marksTally(src, "Щось схоже на [d]големів[d], {0}."), [
    { m: "[d]", mk: "tag", n: 4, have: 2 },      // two of the four still to place → dashed
    { m: "{0}", mk: "ph", n: 1, have: 1 },
  ]);
  assert.deepEqual(marksTally("Switch to <Bold>Stationary Mode</>.", ""), [
    { m: "<Bold>", mk: "tag", n: 1, have: 0 }, { m: "</>", mk: "tag", n: 1, have: 0 }]);
  assert.deepEqual(marksTally("No markup here.", "Тут розмітки немає."), []);
});
