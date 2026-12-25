// The layer laid over a translation field: a transparent copy of the textarea's text (pointer-events: none) with
//   · the spelling's flagged words underlined (roadmap B2) — the browser's spell checking is off there (it checks in the
//     Windows language and knows no game words);
//   · the game's markup tinted (tags, placeholders, \n — the same MARKUP the checks and the machine translation's mask use);
//   · the search's matches (`find: { re, cur }` — ./find.js; `cur` = where the current match starts in this field, else -1).
// The field keeps its own text, caret and selection: it stays a plain textarea (undo, paste, the caret are the browser's).
//   use:spellmark={{ text, errs, tags }} — `errs` were found for `text`: while the field holds other text (being typed)
//   they are not drawn until the editor has checked it; `tags` = tint the markup, always of the text the field holds now.
import { markupSpans } from "@core/translate/mask.mjs";
import { rangesIn } from "./find.js";

const NONE = [];

// Placing a layer reads the field's layout and writes the layer's style; done at once for each of a thousand fields
// mounted together (a search's jump far down the list renders every row above it), each read re-ran the layout the last
// write spoiled. So the layers are placed together, once a frame: every read, then every style, then the scroll offsets
// that changed — setting `scrollTop` lays the page out, and after each style write that was 15 ms a row (2 000 rows of
// Silksong: 14 s in one frame, 2026-12-13).
const toPlace = new Set();
let frame = 0;
function placeLater(measure) {
  toPlace.add(measure);
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    const jobs = [...toPlace];
    toPlace.clear();
    const writes = jobs.map((m) => m());
    const scrolls = writes.map((w) => w?.());
    for (const s of scrolls) s?.();
  });
}

export function spellmark(node, params) {
  let p = params, layer = null, last = null, shownTop = 0;

  // the read (→ the write): the field's box, font and padding copied onto the layer
  function measure() {
    if (!layer || !node.isConnected) return null;
    const cs = getComputedStyle(node);
    const bar = node.offsetWidth - node.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
    const style = {
      left: node.offsetLeft + "px", top: node.offsetTop + "px", width: node.offsetWidth + "px", height: node.offsetHeight + "px",
      font: cs.font, letterSpacing: cs.letterSpacing, tabSize: cs.tabSize,
      padding: cs.padding, paddingRight: `calc(${cs.paddingRight} + ${Math.max(0, bar)}px)`,   // a scrollbar narrows the text
      borderWidth: cs.borderWidth,
    };
    const top = node.scrollTop;
    return () => {
      if (!layer) return null;
      Object.assign(layer.style, style, { visibility: "" });
      return top === shownTop ? null : () => { if (layer) layer.scrollTop = shownTop = top; };
    };
  }
  const place = () => { if (layer) placeLater(measure); };

  const remove = () => { layer?.remove(); layer = null; toPlace.delete(measure); };

  function draw() {
    const t = node.value;
    const errs = node.value === p?.text ? (p?.errs || NONE) : NONE;      // typed text isn't checked yet
    const finds = p?.find?.re ? rangesIn(t, p.find.re) : NONE;
    // nothing this field shows changed → nothing done: the editor updates every row's params when one thing changes
    // (the search's current match, a field typed in), and a redraw reads the layout — 2 800 rows took 17 s (2026-12-13)
    const cur = p?.find?.cur ?? -1;
    const sig = `${p?.tags ? 1 : 0}\u0001${finds.map((x) => `${x.s}-${x.e}${x.s === cur ? "*" : ""}`).join(",")}\u0001${t}`;
    if (last && last.sig === sig && last.errs === errs) return;
    last = { sig, errs };
    const marks = p?.tags ? markupSpans(t, p.markup) : NONE;
    if (!errs.length && !marks.length && !finds.length) { remove(); return; }
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "spellmark";
      layer.setAttribute("aria-hidden", "true");
      layer.style.visibility = "hidden";                                // until it is placed (the next frame)
      shownTop = 0;
      node.after(layer);
    }
    const spans = [...errs.map((x) => ({ s: x.s, e: x.e, cls: x.mixed ? "sperr mixed" : "sperr" })),
      ...marks.map((x) => ({ s: x.s, e: x.e, cls: "mkm" })),
      ...finds.map((x) => ({ s: x.s, e: x.e, cls: x.s === p.find.cur ? "fhit cur" : "fhit" }))].filter((x) => x.e > x.s && x.e <= t.length);
    // pieces between every span's edges, each with the classes of every span over it: a match may cross a tag or a
    // flagged word (a word never overlaps markup — spelltext blanks it)
    const cuts = [...new Set([0, t.length, ...spans.flatMap((x) => [x.s, x.e])])].sort((a, b) => a - b);
    const parts = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i], b = cuts[i + 1], cls = spans.filter((x) => x.s <= a && x.e >= b).map((x) => x.cls).join(" ");
      if (!cls) { parts.push(document.createTextNode(t.slice(a, b))); continue; }
      const u = document.createElement("span");
      u.className = cls;
      u.textContent = t.slice(a, b);
      parts.push(u);
    }
    layer.replaceChildren(...parts);
    place();
  }

  const scroll = () => { if (layer) layer.scrollTop = shownTop = node.scrollTop; };
  const ro = new ResizeObserver(place);
  node.addEventListener("input", draw);                                // the tint follows the typing; underlines wait
  node.addEventListener("scroll", scroll);
  ro.observe(node);
  draw();
  return {
    update(np) { p = np; draw(); },
    destroy() { remove(); ro.disconnect(); node.removeEventListener("input", draw); node.removeEventListener("scroll", scroll); },
  };
}
