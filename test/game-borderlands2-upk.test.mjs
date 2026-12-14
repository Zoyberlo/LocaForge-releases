// The Borderlands 2 plugin's English from the game's packages (roadmap D2, examples/game-borderlands-2: lzo.mjs, upk.mjs,
// english.mjs): LZO1X on hand-made streams, the package reader on packages built here the way BL2 cooks them (plain,
// fully compressed like Startup.upk, partly compressed like the maps), the way to a text inside a struct value, and the
// plugin end to end on a game built here — the files INT lacks laid out as DEU, their English from the packages, a line
// the packages don't give left out, the install read back and removed byte for byte. When the game is installed, its real
// packages are read (never written).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { lzo1xDecompress } from "../examples/game-borderlands-2/lzo.mjs";
import { openPackage, tagsOf, fstringAt, stringArray, structArray } from "../examples/game-borderlands-2/upk.mjs";
import { register, structPaths, structStrings, packageText, REFERENCE } from "../examples/game-borderlands-2/index.mjs";
import { codeAdapter, encodeText, decodeText, gameIO } from "../src/described/code.mjs";
import { installSlot, removeSlot } from "../src/described/install.mjs";

const SEP = String.fromCharCode(0);
const LOC = "WillowGame/Localization";
const REAL = "A:/games/steam/steamapps/common/Borderlands 2";
const TAG = 0x9e2a83c1;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-bl2-upk-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---- bytes ----
const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const latin1 = (s) => [...s].every((c) => c.charCodeAt(0) < 256);
const fstr = (s) => (s === "" ? i32(0) : latin1(s)
  ? Buffer.concat([i32(s.length + 1), Buffer.from(s, "latin1"), Buffer.alloc(1)])
  : Buffer.concat([i32(-(s.length + 1)), Buffer.from(s, "utf16le"), Buffer.alloc(2)]));

/** LZO1X with literals only (what a test needs): one literal run, then the end marker. */
function lzoLiterals(data) {
  const n = data.length;
  assert.ok(n >= 4);
  let head;
  if (n - 3 <= 15) head = [n - 3];
  else {
    let rest = n - 3 - 15;                                        // 0, then 255 per zero byte, then the last byte (1..255)
    const zeros = [];
    while (rest > 255) { zeros.push(0); rest -= 255; }
    head = [0, ...zeros, rest];
  }
  return Buffer.concat([Buffer.from(head), data, Buffer.from([0x11, 0, 0])]);
}
/** A compressed chunk as UE3 writes it: tag, block size, sizes, the blocks' sizes, the blocks. */
function chunk(data, block = 0x20000) {
  const blocks = [];
  for (let o = 0; o < data.length; o += block) blocks.push(data.subarray(o, o + block));
  const comp = blocks.map(lzoLiterals);
  const csize = comp.reduce((n, c) => n + c.length, 0);
  return Buffer.concat([u32(TAG), i32(block), i32(csize), i32(data.length), ...comp.flatMap((c, i) => [i32(c.length), i32(blocks[i].length)]), ...comp]);
}

/** A package as Borderlands 2 cooks them (version 832, licensee 46): summary, names, exports, each object's data (a NetIndex,
 *  then tagged properties up to "None"). `kind`: "plain" | "full" (one chunk from byte 0) | "part" (the summary plain). */
function packageWriter() {
  const names = ["None"];
  const ni = (s) => { let i = names.indexOf(s); if (i < 0) i = names.push(s) - 1; return i; };
  const fname = (s) => Buffer.concat([i32(ni(s)), i32(0)]);
  const tag = (name, type, value, { index = 0, struct } = {}) =>
    Buffer.concat([fname(name), fname(type), i32(value.length), i32(index), struct ? fname(struct) : Buffer.alloc(0), value]);
  const props = (list) => Buffer.concat([...list, fname("None")]);
  return {
    str: (name, s, index = 0) => tag(name, "StrProperty", fstr(s), { index }),
    strs: (name, list) => tag(name, "ArrayProperty", Buffer.concat([i32(list.length), ...list.map(fstr)])),
    structs: (name, elems) => tag(name, "ArrayProperty", Buffer.concat([i32(elems.length), ...elems.map(props)])),
    struct: (name, type, fields) => tag(name, "StructProperty", props(fields), { struct: type }),
    int: (name, v) => tag(name, "IntProperty", i32(v)),
    bool: (name, v) => Buffer.concat([fname(name), fname("BoolProperty"), i32(0), i32(0), Buffer.from([v ? 1 : 0])]),
    byte: (name, v) => Buffer.concat([fname(name), fname("ByteProperty"), i32(1), i32(0), fname("None"), Buffer.from([v])]),
    // objects: [{ name, outer?: index, arch?: index, props?: [tag] }]
    build(objects, kind = "plain") {
      for (const o of objects) ni(o.name);
      const data = objects.map((o) => (o.props ? Buffer.concat([i32(-1), props(o.props)]) : Buffer.alloc(0)));
      const nameTable = Buffer.concat(names.map((s) => Buffer.concat([fstr(s), Buffer.alloc(8)])));
      const nch = kind === "part" ? 1 : 0;
      const summary = (o) => Buffer.concat([
        u32(TAG), u16(832), u16(46), i32(o.total), fstr("None"), u32(0),
        i32(names.length), i32(o.nameOffset), i32(objects.length), i32(o.exportOffset), i32(0), i32(o.exportOffset), i32(o.dependsOffset),
        i32(0), i32(0), i32(0), i32(0), Buffer.alloc(16), i32(0), i32(0), i32(0), i32(0), i32(nch), Buffer.alloc(16 * nch),
      ]);
      const head = summary({ total: 0, nameOffset: 0, exportOffset: 0, dependsOffset: 0 }).length;
      const nameOffset = head, exportOffset = nameOffset + nameTable.length, dependsOffset = exportOffset + 68 * objects.length;
      let off = dependsOffset;
      const offs = data.map((d) => { const o = off; off += d.length; return o; });
      const exportTable = Buffer.concat(objects.map((o, i) => Buffer.concat([
        i32(0), i32(0), i32(o.outer >= 0 ? o.outer + 1 : 0), fname(o.name), i32(o.arch >= 0 ? o.arch + 1 : 0), Buffer.alloc(8),
        i32(data[i].length), i32(offs[i]), i32(0), i32(0), Buffer.alloc(16), i32(0),
      ])));
      const sum = summary({ total: dependsOffset, nameOffset, exportOffset, dependsOffset });
      const plain = Buffer.concat([sum, nameTable, exportTable, ...data]);
      if (kind === "full") return chunk(plain);
      if (kind !== "part") return plain;
      const body = chunk(plain.subarray(head));                  // tables and objects in one chunk, right after the summary
      Buffer.concat([i32(head), i32(plain.length - head), i32(head), i32(body.length)]).copy(sum, head - 16);
      return Buffer.concat([sum, body]);
    },
  };
}

test("LZO1X: literals, an overlapping match, the end marker; a stream that runs out throws", () => {
  assert.equal(lzo1xDecompress(Buffer.from([22, ...Buffer.from("hello"), 0x11, 0, 0]), 5).toString(), "hello");
  // "abc", then a match 3 back for 6 bytes (M2: 0b101_010_00, 0) — the copy overlaps itself
  assert.equal(lzo1xDecompress(Buffer.from([20, ...Buffer.from("abc"), 168, 0, 0x11, 0, 0]), 9).toString(), "abcabcabc");
  const long = crypto.randomBytes(700);
  assert.deepEqual(lzo1xDecompress(lzoLiterals(long), 700), long, "a long literal run (zero bytes extend its length)");
  assert.throws(() => lzo1xDecompress(Buffer.from([22, 104, 101, 108]), 5), /overrun/);
  assert.throws(() => lzo1xDecompress(Buffer.from([22, ...Buffer.from("hello"), 0x11, 0, 0]), 6), /ended at 5 of 6/);
});

test("the package reader: plain, fully and partly compressed — names, paths, tagged properties, strings", () => {
  const W = packageWriter();
  const objects = [
    { name: "GD_Test" },
    { name: "Items", outer: 0 },
    { name: "Gun", outer: 1, props: [W.bool("bAutoAim", true), W.byte("Tier", 2), W.str("Typename", "Pistol"), W.str("Note", "Ünïcødé " + String.fromCharCode(0x2122))] },
    { name: "Psycho", outer: 0, props: [W.structs("PlayThroughs", [[W.str("DisplayName", "Burning Psycho")], [W.int("Level", 3)]]), W.strs("Names", ["On", "Off"])] },
  ];
  const bytes = { plain: W.build(objects), full: W.build(objects, "full"), part: W.build(objects, "part") };
  for (const [kind, b] of Object.entries(bytes)) {
    const file = path.join(tmp, `reader-${kind}.upk`);
    fs.writeFileSync(file, b);
    const pkg = openPackage(file);
    try {
      assert.deepEqual(pkg.exports.map((_, i) => pkg.pathOf(i)), ["GD_Test", "GD_Test.Items", "GD_Test.Items.Gun", "GD_Test.Psycho"], kind);
      const gun = pkg.exports[2], buf = pkg.bytes(gun.off, gun.size), tags = tagsOf(pkg, buf, 4);
      assert.deepEqual(tags.map((t) => `${t.name}:${t.type}`), ["bAutoAim:BoolProperty", "Tier:ByteProperty", "Typename:StrProperty", "Note:StrProperty"], kind);
      assert.equal(fstringAt(buf, tags[2].start).s, "Pistol");
      assert.equal(fstringAt(buf, tags[3].start).s, "Ünïcødé " + String.fromCharCode(0x2122), "a UTF-16 string");
      const ps = pkg.exports[3], pb = pkg.bytes(ps.off, ps.size), pt = tagsOf(pkg, pb, 4);
      const st = structArray(pkg, pb, pt[0].start, pt[0].size);
      assert.equal(st.length, 2);
      assert.equal(fstringAt(pb, st[0][0].start).s, "Burning Psycho");
      assert.equal(stringArray(pb, pt[0].start, pt[0].size), null, "an array of structs isn't strings");
      assert.deepEqual(stringArray(pb, pt[1].start, pt[1].size), ["On", "Off"]);
    } finally { pkg.close(); }
  }
  const garbage = Buffer.alloc(64, 0xff);
  assert.equal(tagsOf({ names: ["None"] }, garbage, 4), null, "bytes that aren't tagged properties");
});

test("the way to a text in a struct value: fields, nested structs, lists, static array elements", () => {
  const steps = (v) => structPaths(v).map((p) => p.steps.map((s) => (s.field !== undefined ? `${s.field}${s.idx !== undefined ? `[${s.idx}]` : ""}` : `#${s.index}`)).join("/"));
  assert.deepEqual(steps("(GradeModifiers=(DisplayName=\"x\"))"), ["GradeModifiers/DisplayName"]);
  assert.deepEqual(steps("(ValueStrings=(\"On\",\"Off\"))"), ["ValueStrings/#0", "ValueStrings/#1"]);
  assert.deepEqual(steps("(DisplayName=\"a\",TransformedNames=((TransformedName=\"b\"),(TransformedName=\"c\")))"),
    ["DisplayName", "TransformedNames/#0/TransformedName", "TransformedNames/#1/TransformedName"]);
  assert.deepEqual(steps("(Text=\"a ; b\",Time=0) ; note"), ["Text"]);
  assert.deepEqual(steps("(Name[2]=\"x\",Obj=Pkg.Thing,Empty=)"), ["Name[2]"]);
  assert.deepEqual(steps("(\"a\",\"b\")"), ["#0", "#1"]);
  assert.deepEqual(steps("(GradeModifiers=)"), []);
  // the same places as the strings the parser names (the ids)
  for (const v of ["(Text=\"q \\\"x\\\"\",Time=0)", "(A=(B=\"1\",C=(\"2\",\"3\")),D=\"4\")"]) {
    assert.deepEqual(structPaths(v).map((p) => p.start), structStrings(v).map((s) => s.start), v);
  }
});

// ---- the plugin end to end on a game built here ----
const game = path.join(tmp, "game");
const put = (rel, data) => { const p = path.join(game, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const ini = (lines) => encodeText(lines.join("\r\n"), "utf16le", { bom: true });
const sha = (p) => crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
const tree = (root) => {
  const out = {};
  const walk = (d, rel = "") => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out[r] = sha(path.join(d, e.name)); } };
  walk(root);
  return out;
};
const DEU_TEST = [
  "[Items.Gun WeaponTypeDefinition]", "Typename=\"Pistole\"", "ItemName=\"Fehlt\"", "",
  "[Items.Gun2 WeaponTypeDefinition]", "Typename=\"Pistole zwei\"", "",
  "[Items.Gun:Card AttributePresentationDefinition]", "Description=\"Karte\"", "",
  "[Pop.Psycho PopulationDefinition]",
  "PlayThroughs[0]=(DisplayName=\"Brennender Psycho\",TransformedNames=((TransformedName=\"Geslaggter Sklave\")))",
  "PlayThroughs[1]=(DisplayName=\"Unbekannt\")", "",
  "[Menu.Options OptionsDefinition]", "Names=(\"Ein\",\"Aus\")", "Labels[1]=\"Zwei\"", "bFlag=True", "",
  "[Cut.Object Foo]", "Name=\"weg\"", "",
];
function buildGame(typename = "Pistol") {
  put("Binaries/Win32/Borderlands2.exe", "MZ");
  put(`${LOC}/INT/WillowGame.int`, ini(["[WillowGame]", "Presence=Preparing", ""]));
  put(`${LOC}/DEU/WillowGame.deu`, ini(["[WillowGame]", "Presence=Vorbereitung", ""]));
  put(`${LOC}/DEU/GD_Test.deu`, ini(DEU_TEST));
  put(`${LOC}/DEU/GD_Other.deu`, ini(["[Thing.A Foo]", "Name=\"Ding\"", ""]));
  const S = packageWriter();
  put("WillowGame/CookedPCConsole/Startup.upk", S.build([
    { name: "GD_Test" }, { name: "Items", outer: 0 },
    { name: "Gun", outer: 1, props: [S.str("Typename", typename), S.bool("bAutoAim", true)] },
    { name: "Gun2", outer: 1, arch: 2, props: [S.int("Damage", 5)] },             // its Typename is its archetype's
    { name: "Card", outer: 2, props: [S.str("Description", "Card " + String.fromCharCode(0x2122))] },
    { name: "Pop", outer: 0 },
    { name: "Psycho", outer: 5, props: [S.structs("PlayThroughs", [
      [S.str("DisplayName", "Burning Psycho"), S.structs("TransformedNames", [[S.str("TransformedName", "Slagged Thrall")]])],
      [S.int("Level", 3)]])] },                                                   // the second has no DisplayName
    { name: "Menu", outer: 0 },
    { name: "Options", outer: 7, props: [S.strs("Names", ["On", "Off"]), S.str("Labels", "Two", 1)] },
  ], "full"));
  const A = packageWriter();
  put("WillowGame/CookedPCConsole/Ash_P.upk", A.build([
    { name: "GD_Other" }, { name: "Thing", outer: 0 }, { name: "A", outer: 1, props: [A.str("Name", "Thing A")] },
    { name: "GD_Test" }, { name: "Items", outer: 3 }, { name: "Gun", outer: 4, props: [A.str("Typename", "Decoy")] },   // Startup.upk comes first
  ], "part"));
}
const scans = [];
const spec = () => { let s; register({ registerGame: (x) => { s = x; }, log: (m) => scans.push(m) }); return s; };

test("the plugin: the files INT lacks as DEU lays them out, their English from the packages; the uncertain lines left out", () => {
  buildGame();
  const g = codeAdapter(spec());
  const ex = g.extract(game);
  const got = Object.fromEntries(ex.files.flatMap((f) => f.entries.map((e) => [`${f.file}${SEP}${e.key}`, e.source])));
  assert.deepEqual(got, {
    [`WillowGame${SEP}WillowGame.Presence`]: "Preparing",
    [`GD_Other${SEP}Thing.A Foo.Name`]: "Thing A",
    [`GD_Test${SEP}Items.Gun WeaponTypeDefinition.Typename`]: "Pistol",
    [`GD_Test${SEP}Items.Gun2 WeaponTypeDefinition.Typename`]: "Pistol",
    [`GD_Test${SEP}Items.Gun:Card AttributePresentationDefinition.Description`]: "Card " + String.fromCharCode(0x2122),
    [`GD_Test${SEP}Pop.Psycho PopulationDefinition.PlayThroughs[0].DisplayName`]: "Burning Psycho",
    [`GD_Test${SEP}Pop.Psycho PopulationDefinition.PlayThroughs[0].TransformedName`]: "Slagged Thrall",
    [`GD_Test${SEP}Menu.Options OptionsDefinition.Names.[0]`]: "On",
    [`GD_Test${SEP}Menu.Options OptionsDefinition.Names.[1]`]: "Off",
    [`GD_Test${SEP}Menu.Options OptionsDefinition.Labels[1]`]: "Two",
  });
  assert.equal(scans.filter((m) => /English from the packages/.test(m)).length, 1);
  g.extract(game);
  assert.equal(scans.filter((m) => /English from the packages/.test(m)).length, 1, "the second read comes from memory");
  assert.ok(g.slots.every((s) => REFERENCE.includes(s)), "every slot is a reference language: no slot file keeps its language");
});

test("install over DEU: the translation in, the rest English, the uncertain lines out; read back; removed byte for byte", () => {
  const g = codeAdapter(spec());
  const before = tree(game);
  const tr = new Map([
    [`GD_Test${SEP}Items.Gun WeaponTypeDefinition.Typename`, "Пістолет"],
    [`GD_Test${SEP}Pop.Psycho PopulationDefinition.PlayThroughs[0].DisplayName`, "Палаючий псих"],
    [`WillowGame${SEP}WillowGame.Presence`, "Підготовка"],
  ]);
  const r = installSlot(g, game, "DEU", tr, { by: "plugin:game-borderlands-2" });
  assert.equal(r.count, 3);
  const deu = decodeText(fs.readFileSync(path.join(game, LOC, "DEU", "GD_Test.deu"))).split("\r\n");
  assert.deepEqual(deu, [
    "[Items.Gun WeaponTypeDefinition]", "Typename=\"Пістолет\"", "",
    "[Items.Gun2 WeaponTypeDefinition]", "Typename=\"Pistol\"", "",
    "[Items.Gun:Card AttributePresentationDefinition]", "Description=\"Card " + String.fromCharCode(0x2122) + "\"", "",
    "[Pop.Psycho PopulationDefinition]",
    "PlayThroughs[0]=(DisplayName=\"Палаючий псих\",TransformedNames=((TransformedName=\"Slagged Thrall\")))", "",
    "[Menu.Options OptionsDefinition]", "Names=(\"On\",\"Off\")", "Labels[1]=\"Two\"", "",
    "[Cut.Object Foo]", "",
  ]);
  assert.equal(removeSlot(game, "plugin:game-borderlands-2").uninstalled, true);
  assert.deepEqual(tree(game), before);
});

test("a changed package is read again (its size and time), not taken from memory", () => {
  buildGame("Pistol!");
  const g = codeAdapter(spec());
  const ex = g.extract(game);
  const gun = ex.files.find((f) => f.file === "GD_Test").entries.find((e) => e.key === "Items.Gun WeaponTypeDefinition.Typename");
  assert.equal(gun.source, "Pistol!");
});

test("a DLC: its own INT and package English, its groups named after its folder, installed into its own slot files", () => {
  const D = "DLC/Test/Compat";
  put(`${D}/Localization/INT/WillowGame.INT`, ini(["[WillowGame]", "Presence=Preparing the DLC", ""]));   // a main game's name
  put(`${D}/Localization/DEU/WillowGame.DEU`, ini(["[WillowGame]", "Presence=Der DLC", ""]));
  put(`${D}/Localization/DEU/GD_Dlc.DEU`, ini(["[Items.Axe WeaponTypeDefinition]", "Typename=\"Axt\"", ""]));
  const S = packageWriter(), P = packageWriter();
  const axe = (W, name) => W.build([{ name: "GD_Dlc" }, { name: "Items", outer: 0 }, { name: "Axe", outer: 1, props: [W.str("Typename", name)] }]);
  put(`${D}/Content/Dlc_P.upk`, axe(S, "Axe"));
  put(`${D}/Content/Patch/Dlc_P.upk`, axe(P, "Axe (patched)"));                  // the patch is the newer copy
  fs.mkdirSync(path.join(game, "DLC", "NoText", "Compat", "Content"), { recursive: true });   // a DLC without text: no unit
  const g = codeAdapter(spec());
  const ex = g.extract(game);
  const of = (file, key) => ex.files.find((f) => f.file === file)?.entries.find((e) => e.key === key)?.source;
  assert.equal(of("WillowGame", "WillowGame.Presence"), "Preparing", "the main game's group keeps its name");
  assert.equal(of("DLC/Test/WillowGame", "WillowGame.Presence"), "Preparing the DLC");
  assert.equal(of("DLC/Test/GD_Dlc", "Items.Axe WeaponTypeDefinition.Typename"), "Axe (patched)");
  assert.ok(!ex.files.some((f) => f.file.startsWith("DLC/NoText")));

  const before = tree(game);
  const tr = new Map([[`DLC/Test/WillowGame${SEP}WillowGame.Presence`, "Готуємо DLC"], [`DLC/Test/GD_Dlc${SEP}Items.Axe WeaponTypeDefinition.Typename`, "Сокира"],
    [`WillowGame${SEP}WillowGame.Presence`, "Підготовка"]]);
  const r = installSlot(g, game, "DEU", tr, { by: "plugin:game-borderlands-2" });   // read back inside: one wrong line takes it out
  assert.equal(r.count, 3);
  const deu = (rel) => decodeText(fs.readFileSync(path.join(game, ...rel.split("/")))).split("\r\n");
  assert.deepEqual(deu(`${D}/Localization/DEU/WillowGame.DEU`), ["[WillowGame]", "Presence=Готуємо DLC", ""]);
  assert.deepEqual(deu(`${D}/Localization/DEU/GD_Dlc.DEU`), ["[Items.Axe WeaponTypeDefinition]", "Typename=\"Сокира\"", ""]);
  assert.deepEqual(deu(`${LOC}/DEU/WillowGame.deu`), ["[WillowGame]", "Presence=Підготовка", ""]);
  assert.equal(removeSlot(game, "plugin:game-borderlands-2").uninstalled, true);
  assert.deepEqual(tree(game), before);
});

const hasGame = fs.existsSync(path.join(REAL, "WillowGame", "CookedPCConsole", "Startup.upk"));
test("the real game's packages (only read): the English of the files INT lacks", { skip: !hasGame && "Borderlands 2 is not installed here" }, () => {
  const files = packageText(REAL, gameIO(REAL));
  const lines = files.flatMap((f) => f.lines.filter((l) => l.english).map((l) => ({ base: f.base, l })));
  assert.ok(files.length > 200 && lines.length > 2000, `${files.length} files, ${lines.length} lines`);
  const english = (base, re) => lines.find((x) => x.base === base && re.test(x.l.raw))?.l.english;
  assert.deepEqual(english("GD_Population_Psycho", /DisplayName="Brennender Psycho"/), ["Burning Psycho", "Slagged Thrall"], "a struct in a list in a list");
  assert.deepEqual(english("GD_AllCustoms_MainGame", /="Großherzig"/), ["Magmanimous"]);
});
