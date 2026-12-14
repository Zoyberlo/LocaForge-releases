// __NAME__ — a LocaForge game plugin (roadmap D2). LocaForge does the safe part: the extraction, the editor, the install
// with a backup of every file it replaces and a read-back, the one-click check, the player package, the removal byte for
// byte. You write two functions:
//   read(root, lang, io)          → the game's text in one of its languages: [{ group, key, text, note? }]
//   write(root, lang, texts, io)  → the bytes of the files that make `lang` hold `texts`: [{ path, data }]
// `texts` is a Map("group" + NUL + "key" → text) with every line of the source: the translation, or the source text where
// there is none. After your write, your read of that language must give back exactly those texts — that is the check.
// `io` reaches inside the game folder only: io.text(rel) (UTF-8 / UTF-16 by the BOM), io.read(rel) → Buffer,
// io.list(relDir), io.exists(rel), io.encode(text, "utf8" | "utf16le", { bom }). The guide: docs/PLUGIN-SDK.md.
//
// This template works for a made-up game whose text is Text/<lang>.txt with lines KEY=text — change it for yours.
const SEP = String.fromCharCode(0);
const file = (lang) => `Text/${lang}.txt`;

function parse(text) {
  return (text ?? "").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => {
    const i = l.indexOf("=");
    return { key: l.slice(0, i), value: l.slice(i + 1) };
  });
}

export function register(host) {
  host.registerGame({
    name: "__NAME__",
    engine: "",                               // the game's engine, shown instead of "plugin:__ID__"
    match: { files: ["Game.exe"] },           // the files that tell this game's folder apart (all must exist)
    source: "en",                             // the game's own code of the language to translate from
    languages: { en: "en", de: "de" },        // the game's codes → ISO codes. Never Russian: not the source, not a slot
    // slots: ["de"],                         // the languages a translation may go over (default: all but the source)
    read(root, lang, io) {
      return parse(io.text(file(lang))).map((l) => ({ group: "Text", key: l.key, text: l.value }));
    },
    write(root, lang, texts, io) {
      const lines = (io.text(file("en")) ?? "").split(/\r?\n/).map((l) => {
        const i = l.indexOf("=");
        if (i < 0) return l;
        const key = l.slice(0, i);
        return `${key}=${texts.get(`Text${SEP}${key}`) ?? l.slice(i + 1)}`;
      });
      return [{ path: file(lang), data: io.encode(lines.join("\r\n"), "utf8") }];
    },
  });
  host.log("game plugin loaded");
}
