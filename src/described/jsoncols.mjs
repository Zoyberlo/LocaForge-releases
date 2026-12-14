// "json" text of a described game (roadmap D1): one JSON file holding every language, an entry per string reached by
// a path pattern ("*.*" = every value two levels down), its languages in array COLUMNS (Morbid: The Seven Acolytes —
// { category: { key: [category, key, en, en, fr, de, es, ru, …] } }). Written SURGICALLY: only the string values that
// change are replaced in the original text, so the file keeps every other byte (formatting, key order, a GameMaker
// trailing NUL).

/** Every string value of a JSON text with its place: Map(JSON.stringify(path) → [start, end]) — the span of the
 *  quoted literal. Throws on text that isn't JSON. */
export function stringSpans(text) {
  const spans = new Map(), stack = [];          // stack: { obj: bool, key: string|null, i: number }
  let pos = 0;
  const ws = () => { while (pos < text.length && " \t\r\n".includes(text[pos])) pos++; };
  const str = () => {
    const start = pos++;
    while (pos < text.length && text[pos] !== "\"") pos += text[pos] === "\\" ? 2 : 1;
    if (pos >= text.length) throw new Error(`unterminated string at ${start}`);
    pos++;
    return [start, pos];
  };
  const path = () => stack.map((f) => (f.obj ? f.key : f.i));
  const value = () => {
    ws();
    const c = text[pos];
    if (c === "\"") { const span = str(); spans.set(JSON.stringify(path()), span); return; }
    if (c === "{") {
      pos++; const f = { obj: true, key: null, i: 0 }; stack.push(f); ws();
      if (text[pos] === "}") { pos++; stack.pop(); return; }
      for (;;) {
        ws();
        if (text[pos] !== "\"") throw new Error(`a key expected at ${pos}`);
        const [ks, ke] = str(); f.key = JSON.parse(text.slice(ks, ke)); ws();
        if (text[pos++] !== ":") throw new Error(`":" expected at ${pos - 1}`);
        value(); ws();
        if (text[pos] === ",") { pos++; continue; }
        if (text[pos] === "}") { pos++; break; }
        throw new Error(`"," or "}" expected at ${pos}`);
      }
      stack.pop(); return;
    }
    if (c === "[") {
      pos++; const f = { obj: false, key: null, i: 0 }; stack.push(f); ws();
      if (text[pos] === "]") { pos++; stack.pop(); return; }
      for (;;) {
        value(); ws();
        if (text[pos] === ",") { pos++; f.i++; continue; }
        if (text[pos] === "]") { pos++; break; }
        throw new Error(`"," or "]" expected at ${pos}`);
      }
      stack.pop(); return;
    }
    const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(pos, pos + 64));
    if (!m) throw new Error(`a value expected at ${pos}`);
    pos += m[0].length;
  };
  value(); ws();
  return spans;
}

/** The nodes a path pattern reaches: [{ path, node }] — "*" = any key / index, anything else = that key. */
export function entriesAt(root, pattern) {
  const segs = String(pattern || "*").split(".");
  let level = [{ path: [], node: root }];
  for (const seg of segs) {
    const next = [];
    for (const { path, node } of level) {
      if (!node || typeof node !== "object") continue;
      const keys = Array.isArray(node) ? node.map((_, i) => i) : Object.keys(node);
      for (const k of seg === "*" ? keys : keys.filter((x) => String(x) === seg)) next.push({ path: [...path, k], node: node[k] });
    }
    level = next;
  }
  return level;
}

/** The JSON of a text that may end in NUL bytes (GameMaker writes them): { data, body, tail }. */
export function parseLoose(text) {
  const s = String(text).replace(/^\uFEFF/, "");
  const tail = /\u0000*$/.exec(s)[0];
  const body = s.slice(0, s.length - tail.length);
  return { data: JSON.parse(body), body, tail, bom: String(text).startsWith("\uFEFF") ? "\uFEFF" : "" };
}

/** `text` with the strings at `changes` ([{ path, value }]) replaced, everything else byte for byte. → { text, replaced } */
export function replaceStrings(text, changes) {
  const { body, tail, bom } = parseLoose(text);
  const spans = stringSpans(body), edits = new Map();          // start → [start, end, literal]; a later change wins
  for (const c of changes) {
    const span = spans.get(JSON.stringify(c.path));
    if (span) edits.set(span[0], [...span, JSON.stringify(String(c.value))]);
  }
  // pieces joined once: re-slicing a 3 MB text per edit (Morbid: ~3000 edits) took seconds
  const parts = [];
  let at = 0;
  for (const [s, e, lit] of [...edits.values()].sort((a, b) => a[0] - b[0])) { parts.push(body.slice(at, s), lit); at = e; }
  parts.push(body.slice(at));
  return { text: bom + parts.join("") + tail, replaced: edits.size };
}
