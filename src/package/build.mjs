// The player package (roadmap stage C): one zip a player installs WITHOUT LocaForge.
//   Встановити українську.exe   our installer (tools/lfsetup.cs) — finds the game, installs, removes byte-exactly
//   package.json                 what to install: the files (size, SHA-1), Godot .pck patches, parts to leave alone when
//                                the game already has them (another mod's BepInEx), files the installer downloads itself
//   README.txt                   for the player, in Ukrainian
//   licenses/LocaForge — GPL-3.0.txt   the installer is LocaForge's, free software: passed on with its licence + source link
//   licenses/<part> — <licence>.txt   the third-party runtime the files carry (BepInEx, HarmonyX, MonoMod, Mono.Cecil,
//                                XUnity.AutoTranslator — ./notices.mjs, inventory 6b #10)
//   files/…                      the translation laid out like the game folder;   patch/…  bytes for the .pck patches
// Never the game's own files. The engine part comes from the installer registry (`installer.package`), so nothing here
// branches on the engine. Optionally a second zip for LBK Launcher: the `files/` tree at the archive root (LBK copies an
// archive over the game folder and reads nothing inside it) — only when nothing has to be patched in place. It carries
// the licences of what it ships (`notices`: a donor font's OFL) and nothing else of ours: no README — a README.txt
// copied over the game folder would replace the game's own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { getInstaller } from "../plugins/registry.mjs";
import * as store from "../translate/store.mjs";
import { writeZip } from "./zip.mjs";
import { setupExe, SETUP_NAME } from "./installer.mjs";
import { runtimeNotices, runtimeParts } from "./notices.mjs";
import { ROOT } from "../root.mjs";
import { NEED_PYTHON } from "../server/util.mjs";
import { SOURCE_URL } from "../server/update.mjs";

export const PACKAGE_FORMAT = "locaforge-package";
export const LICENSE_NAME = "licenses/LocaForge — GPL-3.0.txt";
const sha1 = (b) => crypto.createHash("sha1").update(b).digest("hex");

function listFiles(dir, base = dir, out = []) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(p, base, out); else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out.sort();
}

const appVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version; } catch { return "?"; } };
const safeName = (s) => String(s || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
const langUk = (code) => { try { return new Intl.DisplayNames(["uk"], { type: "language" }).of(code); } catch { return code; } };

/** The player's README: what this is, how to install and remove it, and the machine-translation label. `thirdParty` = the
 *  names of the third-party runtime parts the package carries (./notices.mjs) — their licences are in licenses/. */
export function readme(m, { thirdParty = [] } = {}) {
  const t = m.translation, g = m.game;
  const play = t.play === "slot" ? `У налаштуваннях гри виберіть мову «${langUk(t.slot)}» — переклад встановлено замість неї.`
    : t.play === "language" ? "У налаштуваннях гри виберіть мову «Українська» — вона з'явиться окремим пунктом, а решта мов гри лишаться як були."
    : t.play === "culture" ? "Виберіть у налаштуваннях гри українську мову; якщо її там немає, гра покаже переклад, коли мовою Windows вибрано українську."
      : "Запустіть гру — переклад з'явиться без жодних налаштувань.";
  const machine = t.machine === "unedited" ? "Увага: це машинний переклад, людина його не вичитувала."
    : t.machine === "edited" ? "Переклад зроблено за допомогою машинного перекладу й вичитано людиною." : "";
  const sep = !!t.separateLocale;                          // roadmap U3: our plugin gives the game's menu «Українська»
  const lines = [
    `${g.name} — українська локалізація`,
    `Версія ${t.version}${t.authors ? ` · ${t.authors}` : ""}`,
    g.build ? `Зроблено для збірки гри ${g.build} (Steam). Якщо гру оновили, частина тексту може лишитися англійською.` : "",
    machine, String(t.notes || "").replace(/\r?\n/g, "\r\n"),     // a note typed on several lines: CRLF like the rest
    "",
    "ЯК ВСТАНОВИТИ",
    "1. Розпакуйте архів у будь-яку теку.",
    `2. Запустіть «${SETUP_NAME}»: програма сама знайде гру в Steam (або натисніть «Змінити…» і вкажіть теку гри), потім — «Встановити».`,
    "   Windows може попередити про невідомого видавця: «Докладніше» → «Усе одно запустити».",
    `3. ${play}`,
    ...sep ? ["   У меню мов гри з'явиться окремий пункт «Українська», а англійська лишиться англійською. Лівий Alt+L перемикає між українською і мовою, вибраною перед нею.",
      "   Якщо меню гри має власний незмінний список мов, українську вмикає сам плагін, а повернутися до іншої мови можна через лівий Alt+L (правий Alt у Windows діє як Ctrl+Alt).",
      // an IL2CPP game (U3 IL2CPP): BepInEx 6 generates the game's interop assemblies on the first start
      ...t.separateLocale.il2cpp ? ["   Перший запуск гри після встановлення триває довше (хвилину-дві): BepInEx готує гру. Українська вмикається за кілька секунд після того, як завантажаться перші сцени."] : []] : [],
    "",
    "ЯК ПРИБРАТИ",
    "Запустіть ту саму програму й натисніть «Прибрати» — файли гри повернуться точно такими, як були.",
    "",
    "ЩО ВСЕРЕДИНІ",
    // a Unity package without XUnity (the separate locale of Team Cherry's — src/install/unity.mjs): BepInEx and our plugin
    "Лише переклад" + (m.install.files.some((f) => f.path.startsWith("BepInEx/plugins/XUnity.AutoTranslator/")) ? " і BepInEx з XUnity.AutoTranslator, які показують його в грі"
      : m.install.files.some((f) => f.path.startsWith("BepInEx/")) ? " і BepInEx" : "")
      + (sep ? ", та плагін LocaForge.Locale (BepInEx/plugins/LocaForge.Locale), який додає українську до меню мов гри" : "") + ". Файлів самої гри в архіві немає.",
    ...t.textures ? [`Перекладених зображень: ${t.textures} — XUnity.AutoTranslator показує їх у грі замість англійських.`] : [],
    ...thirdParty.length ? [`Ліцензії сторонніх програм в архіві (${thirdParty.join(", ")}) — у теці licenses.`] : [],
    ...(t.warnings || []).includes("antiCheat")
      ? ["У мережевих іграх з античитом BepInEx може заважати входу — грайте офлайн або приберіть переклад."] : [],
    // the game ships its own MonoMod (Haste): our doorstop_config.ini gives BepInEx's libraries first (src/install/unity.mjs)
    ...(t.warnings || []).includes("bitmapFonts")
      ? ["У шрифтах гри немає літер Ґ, Є, І, Ї, а цей пакет їх не додає: на їхньому місці в грі будуть пропуски.", ""] : [],
    ...(t.warnings || []).includes("ownMonoMod")
      ? ["Гра має власну бібліотеку MonoMod, тому BepInEx завантажує свої бібліотеки першими: поки переклад встановлено, моди гри зі Steam Workshop можуть не працювати. «Прибрати» повертає все як було."] : [],
    ...fontLines(t.fontsReplaced || []),
    "",
    `Зроблено в LocaForge ${m.tool.replace(/^LocaForge /, "")}.`,
    sep ? `Програма встановлення й плагін LocaForge.Locale — частини LocaForge, вільної програми за ліцензією GNU GPL v3 або новішою (${LICENSE_NAME}).`
      : `Програма встановлення — частина LocaForge, вільної програми за ліцензією GNU GPL v3 або новішою (${LICENSE_NAME}).`,
    `Вихідний код: ${SOURCE_URL}`,
  ];
  return "\uFEFF" + lines.filter((l, i) => l !== "" || lines[i - 1] !== "").join("\r\n") + "\r\n";
}

/** The README's lines on the replaced fonts: by the free donor, and by the translator's own files (src/fonts/own.mjs). */
export function fontLines(fonts) {
  const names = (list, k) => [...new Set(list.map((f) => f[k]))].join(", "), free = fonts.filter((f) => !f.own), own = fonts.filter((f) => f.own);
  return [...(free.length ? [`Шрифти гри без українських літер (${names(free, "was")}) замінено вільним шрифтом ${free[0].donor} — ліцензія в теці licenses.`] : []),
    ...(own.length ? [`Шрифти гри (${names(own, "was")}) замінено шрифтами, які додали автори перекладу: ${names(own, "donor")}.`] : [])];
}

/** The Doorstop proxy DLLs among a package's files (root-level DLLs beside `doorstop_config.ini`): under Proton a
 *  player needs WINEDLLOVERRIDES for each, or Wine loads its own and BepInEx never starts. */
export function proxyDlls(paths) {
  if (!paths.includes("doorstop_config.ini")) return [];
  return paths.filter((p) => /^[^/]+\.dll$/i.test(p)).map((p) => p.slice(0, -4).toLowerCase());
}

/** What a player deletes to take the translation out BY HAND (Linux: no installer there): the mod's own folders
 *  (`ownDirs`: a language's folder we made), else each file — never a folder the game has files in. [] = it replaces the
 *  game's own files (a described game's slot): only Steam's file check brings those back. (DEF-284: the first folder of
 *  every path was named — an Unreal game's whole content folder, a described game's texts.) */
export function removeByHand(manifest, ownDirs = []) {
  const { files, checkCreated } = manifest.install;
  if (checkCreated && manifest.translation.play === "slot") return [];
  const dirs = [...["BepInEx", "dotnet"], ...ownDirs];
  return [...new Set(files.map((f) => dirs.find((d) => f.path.startsWith(d + "/")) || f.path))].sort();
}

/** What a built package tells a publishing page (LBK's form, a Steam guide) — kept in game.json `package.built`. */
function summaryOf(manifest, thirdParty, ownDirs) {
  const t = manifest.translation, paths = manifest.install.files.map((f) => f.path);
  return { play: t.play, slot: t.slot, version: t.version, build: manifest.game.build, lines: t.lines, warnings: t.warnings,
    fontsReplaced: (t.fontsReplaced || []).length, textures: t.textures || 0, separateLocale: !!t.separateLocale,
    il2cpp: !!t.separateLocale?.il2cpp, overlay: paths.some((p) => p.startsWith("BepInEx/plugins/XUnity.AutoTranslator/")),
    // the fonts changed: replaced (Unreal), or the separate locale's letter forms / fallback (forms.tsv) — LBK's «Шрифти»
    fontsChanged: !!(t.fontsReplaced || []).length || paths.some((p) => /(^|\/)forms\.tsv$/i.test(p)),
    proxies: proxyDlls(paths), thirdParty, patches: manifest.install.patches.length, files: paths.length,
    remove: removeByHand(manifest, ownDirs) };
}

/**
 * Build the package. `o` = { appid, name, analysis, target, slot, version, authors, notes, machine ("none" | "edited"
 * | "unedited"), outDir, lbk, fonts, separateLocale, variant?, archive? }. `variant` = the variant's name, added to the
 * file names (`<Game> — українська 1.0 (<variant>).zip`; ./variants.mjs passes it only when a build has several);
 * `archive: false` = no installer zip (only the LBK one). `fonts` = the game fonts the Install tab chose to replace (paths, as
 * for the install: Unreal → Noto Sans in our pak). `separateLocale` = the Install tab's separate locale (roadmap U3,
 * Unity): the engine part carries our plugin. Returns { zip, lbkZip, files, size, count, separateLocale?, summary }
 * (`zip` null with `archive: false`).
 */
export async function buildPackage(o, onP) {
  const engine = o.analysis?.engine?.name;
  const inst = getInstaller(engine);
  if (!inst?.package) throw new Error(`a player package can't be made for ${engine || "this game"} yet`);
  if (!o.outDir || !fs.existsSync(o.outDir)) throw new Error("no folder to save the package into");
  const exe = setupExe();                                       // fail before any download
  let license;                                                  // the installer goes out with its licence (GPL-3.0-or-later)
  try { license = fs.readFileSync(path.join(ROOT, "LICENSE")); } catch { throw new Error("LocaForge's LICENSE is missing — the installer can't be passed on without it"); }
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "locaforge-package-"));
  try {
    const target = o.target || "uk";
    const fonts = Array.isArray(o.fonts) ? o.fonts.map(String) : [];
    // `separateLocale` (roadmap U3, Unity): the engine part carries our plugin too, compiled against this copy of the game
    const part = await inst.package({ appid: o.appid, analysis: o.analysis, target, slot: o.slot, fonts, ...(o.separateLocale ? { separateLocale: true } : {}) },
      { stageDir: stage, onP });
    if (part?.needKey) throw new Error("the game's AES key is needed first — find it on the Text tab");
    if (part?.needPython) throw new Error(NEED_PYTHON);
    if (part?.error) throw new Error(part.error);
    const files = listFiles(path.join(stage, "files")).map((rel) => {
      const data = fs.readFileSync(path.join(stage, "files", ...rel.split("/")));
      return { path: rel, size: data.length, sha1: sha1(data) };
    });
    const patches = (part.patches || []).map((p) => {
      const data = fs.readFileSync(path.join(stage, ...p.data.split("/")));
      return { ...p, size: data.length, sha1: sha1(data) };
    });
    if (!files.length && !patches.length) throw new Error("nothing to put into the package");
    const prog = store.progress(o.appid, target) || {};
    const manifest = {
      format: PACKAGE_FORMAT, version: 1, id: `${o.appid}-${target}`, created: new Date().toISOString(), tool: `LocaForge ${appVersion()}`,
      game: { name: o.name, appid: String(o.appid), engine, build: store.getGame(o.appid)?.buildid || null, check: part.check || [] },
      translation: { language: target, version: o.version || "1.0", authors: o.authors || "", notes: o.notes || "",
        machine: ["edited", "unedited"].includes(o.machine) ? o.machine : "none", slot: part.slot || target, play: part.play || "auto",
        warnings: part.warnings || [], fontsReplaced: part.fontsReplaced || [], ...(part.textures ? { textures: part.textures } : {}),
        ...(part.separateLocale ? { separateLocale: part.separateLocale } : {}),
        lines: { translated: prog.translated ?? part.count ?? 0, total: prog.total ?? 0, machine: prog.machine ?? 0 } },
      install: { files, patches, groups: part.groups || [], keepIfForeign: part.keepIfForeign || [], fetch: part.fetch || [], ...(part.checkCreated ? { checkCreated: true } : {}),
        ...(part.runtimeOutput?.length ? { runtimeOutput: part.runtimeOutput } : {}) },
    };
    if (o.variant) manifest.translation.variant = String(o.variant);
    const base = `${safeName(o.name) || o.appid} — українська ${safeName(manifest.translation.version)}${o.variant && safeName(o.variant) ? ` (${safeName(o.variant)})` : ""}`;
    // the licences of the third-party runtime among the files (BepInEx, XUnity.AutoTranslator and what they bring)
    const runtime = runtimeNotices(files.map((f) => f.path));
    const thirdParty = runtimeParts(files.map((f) => f.path)).parts.map((p) => p.name);
    const payload = [
      ...files.map((f) => ({ name: `files/${f.path}`, data: fs.readFileSync(path.join(stage, "files", ...f.path.split("/"))) })),
      ...patches.map((p) => ({ name: p.data, data: fs.readFileSync(path.join(stage, ...p.data.split("/"))) })),
    ];
    const notices = [...(part.notices || []), ...runtime];      // licences of what the package carries (a donor font's OFL, the runtime)
    const archive = o.archive !== false || !o.lbk || patches.length;   // never nothing: no LBK zip → the installer's
    const zip = archive ? path.join(o.outDir, `${base}.zip`) : null;
    const size = !archive ? 0 : writeZip(zip, [
      { name: SETUP_NAME, data: fs.readFileSync(exe) },
      { name: "README.txt", data: Buffer.from(readme(manifest, { thirdParty }), "utf8") },
      { name: "package.json", data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8") },
      { name: LICENSE_NAME, data: license },
      ...notices,
      ...payload,
    ]);
    let lbkZip = null;
    if (o.lbk && !patches.length) {
      // the same files (they carry the donor font) → the same licences beside them; LBK copies them into the game folder
      lbkZip = path.join(o.outDir, `${base} (LBK).zip`);
      writeZip(lbkZip, [...payload.filter((e) => e.name.startsWith("files/")).map((e) => ({ name: e.name.slice(6), data: e.data })), ...notices]);
    }
    return { zip, lbkZip, lbkSkipped: !!(o.lbk && patches.length), files: files.length, size, count: manifest.translation.lines.translated,
      ...(part.separateLocale ? { separateLocale: part.separateLocale } : {}), summary: summaryOf(manifest, thirdParty, part.ownDirs), manifest };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
