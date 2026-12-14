// Translation memory (roadmap B5): which words of a match's source differ from the line being translated — the part of
// the match's translation the translator will have to change. Words compare lower-case (as the % does); spaces are
// never marked.
// Chinese and Japanese write no spaces: a Han / kana character is a token of its own, else a whole sentence was one
// "word" and any change marked all of it (inventory 40)
const TOKEN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])[\p{L}\p{N}])+|[^\s\p{L}\p{N}]+|\s+/gu;

/** The match's source as segments [{ t, d }]: `d` = not in the line. Too long to compare → the text unmarked. */
export function diffWords(line, match) {
  const a = String(line ?? "").match(TOKEN) || [], b = String(match ?? "").match(TOKEN) || [];
  if (!b.length) return [];
  if (a.length * b.length > 250000) return [{ t: String(match), d: false }];
  const A = a.map((x) => x.toLowerCase()), B = b.map((x) => x.toLowerCase());
  const n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));   // longest common run of tokens from (i, j)
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const keep = new Array(m).fill(false);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (A[i] === B[j]) { keep[j] = true; i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  const out = [];
  b.forEach((t, j) => {
    const d = !keep[j] && /\S/.test(t);
    const last = out[out.length - 1];
    if (last && last.d === d) last.t += t;
    else out.push({ t, d });
  });
  return out;
}

/** `text` as segments [{ t, hl }] with every occurrence of `needle` (letter case aside) marked — search results. */
export function markAll(text, needle) {
  const s = String(text ?? ""), n = String(needle ?? "").trim().toLowerCase();
  if (!n) return [{ t: s, hl: false }];
  const low = s.toLowerCase(), out = [];
  if (low.length !== s.length) return [{ t: s, hl: false }];   // a letter whose lower case is longer (İ): no offsets to trust
  let at = 0;
  for (let i = low.indexOf(n); i >= 0; i = low.indexOf(n, i + n.length)) {
    if (i > at) out.push({ t: s.slice(at, i), hl: false });
    out.push({ t: s.slice(i, i + n.length), hl: true });
    at = i + n.length;
  }
  if (at < s.length) out.push({ t: s.slice(at), hl: false });
  return out;
}
