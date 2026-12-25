// A Steam guide for the player package (docs/PLAN-PUBLISH-VARIANTS-2026-12.md, the «Посібник Steam» tab).
// A Steam guide holds only text and pictures, so the zips go to a host the translator picks and the guide links them
// (`links`: variant name → URL; LocaForge uploads nothing). The text is Steam's markup ([h1] [b] [url=…] [list] [olist]
// [code] [hr]… — steamcommunity.com/comment/Guide/formattinghelp, read 2026-12-17), one section per part of the guide,
// each pasted into the guide's editor on its own. A section is kept under SECTION_LIMIT: a forum test (unofficial)
// put Steam's cap near 8 000 characters, and saving past it fails with «Failure Code: 8».
// The text is the player's, in Ukrainian, like the README (./build.mjs readme) — not the window's i18n.
import { SETUP_NAME } from "./installer.mjs";
import { SOURCE_URL } from "../server/update.mjs";

export const SECTION_LIMIT = 8000;
const langUk = (code) => { try { return new Intl.DisplayNames(["uk"], { type: "language" }).of(code); } catch { return code; } };
const mb = (n) => (n / 1048576).toFixed(1).replace(".", ",");
const fmt = (n) => Number(n || 0).toLocaleString("uk-UA");
/** Steam's markup has no escape but [noparse]: a typed «[» in a name or a note would open a tag. */
const plain = (s) => (/[[\]]/.test(String(s)) ? `[noparse]${s}[/noparse]` : String(s ?? ""));

/** How a variant puts the translation into the game, in a player's words. */
export function howOf(s = {}) {
  if (s.separateLocale) return "окрема мова «Українська» в меню мов гри" + (s.overlay ? " (решту тексту перекладає XUnity.AutoTranslator)" : "");
  if (s.overlay) return "переклад поверх англійського тексту гри (XUnity.AutoTranslator)";
  if (s.play === "slot") return `замість мови «${langUk(s.slot)}»`;
  if (s.play === "culture" || s.play === "language") return "окрема мова гри — українська";
  return "";
}

/** The guide: { title, description, sections: [{ key, title, body, long }], variants } from publishInfo's answer
 *  (./variants.mjs) and the game's name. Only built variants with the installer zip are offered for download. */
export function steamGuide({ name, info }) {
  const built = (info.built || []).filter((b) => b.zip);
  const links = info.links || {};
  const n = info.numbers || {}, first = built[0]?.summary || {};
  const many = built.length > 1;
  const type = info.type === "ai-unedited" ? "Машинний переклад, людина його ще не вичитала."
    : info.type === "ai-edited" ? "Зроблено за допомогою машинного перекладу й вичитано людиною." : "";
  const sections = [];
  const add = (key, title, lines) => {
    const body = lines.filter((l) => l != null && l !== false).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    sections.push({ key, title, body, long: body.length > SECTION_LIMIT });
  };

  add("about", "Про переклад", [
    `[h1]${plain(name)} — українська локалізація[/h1]`,
    `Версія ${plain(info.version)}${info.authors ? ` · ${plain(info.authors)}` : ""}`,
    "[list]",
    `[*]Перекладено рядків: ${fmt(n.translated)} з ${fmt(n.total)} (${info.progress?.translation ?? 0}%).`,
    type && `[*]${type}`,
    first.build && `[*]Зроблено для збірки гри ${first.build} (Steam). Якщо гру оновили, частина тексту може лишитися англійською.`,
    "[/list]",
    info.notes && plain(info.notes),
  ]);

  add("download", "Завантаження", [
    built.length ? null : "Архів ще не зібрано: зберіть пакет у LocaForge.",
    many ? "Переклад один, способів встановити його кілька. Виберіть один архів:" : null,
    "[list]",
    ...built.map((b) => {
      const label = b.variant ? `[b]${plain(b.variant)}[/b] — ` : "";
      const how = howOf(b.summary);
      const link = links[b.variant || ""] ? `[url=${links[b.variant || ""]}]завантажити (${mb(b.zipSize)} МБ)[/url]` : `[i]посилання ще не вписано[/i] (${mb(b.zipSize)} МБ)`;
      return `[*]${label}${how ? `${how}: ` : ""}${link}`;
    }),
    "[/list]",
  ]);

  add("install", "Встановлення (Windows)", [
    "[olist]",
    "[*]Розпакуйте архів у будь-яку теку.",
    `[*]Запустіть «${SETUP_NAME}»: програма сама знайде гру в Steam (або натисніть «Змінити…» і вкажіть теку гри), потім — «Встановити».`,
    "[*]Windows може попередити про невідомого видавця: «Докладніше» → «Усе одно запустити».",
    `[*]${first.play === "slot" ? `У налаштуваннях гри виберіть мову «${langUk(first.slot)}» — переклад встановлено замість неї.`
      : first.play === "culture" || first.play === "language" ? "Виберіть у налаштуваннях гри українську мову."
        : "Запустіть гру."}`,
    "[/olist]",
    first.il2cpp ? "Перший запуск після встановлення триває довше (хвилину-дві): BepInEx готує гру." : null,
    "Програма встановлення не змінює жодного файлу гри без змоги повернути його: «Прибрати» повертає все як було.",
  ]);

  // Linux / Steam Deck: the installer is a Windows (.NET Framework) program — by hand: files/ into the game folder,
  // and the launch parameter when the package starts BepInEx through Doorstop's proxy DLL
  const proxies = first.proxies || [];
  // a package built before 2026-12-25 kept `top` (the first folder of each path): right for a Unity mod only (DEF-284)
  const remove = first.remove || (proxies.length ? first.top : null);
  add("linux", "Linux і Steam Deck", first.patches ? [
    "Цей переклад вписується в архів гри, тож потрібна програма встановлення для Windows. На Linux і Steam Deck його не перевіряли.",
  ] : [
    "Програма встановлення працює лише у Windows. На Linux і Steam Deck переклад ставиться вручну:",
    "[olist]",
    "[*]Розпакуйте архів.",
    "[*]Скопіюйте все з теки [b]files[/b] у теку гри (Steam → гра → «Керувати» → «Переглянути локальні файли»), замінюючи файли.",
    proxies.length ? `[*]Steam → гра → «Властивості» → «Параметри запуску», впишіть:\n[code]WINEDLLOVERRIDES="${proxies.map((p) => `${p}=n,b`).join(";")}" %command%[/code]` : null,
    "[/olist]",
    proxies.length ? "Без цього параметра Proton завантажує власну бібліотеку замість BepInEx, і переклад не з'являється." : null,
    !remove ? null : remove.length ? `Щоб прибрати переклад, видаліть із теки гри: ${remove.map((t) => `[b]${plain(t)}[/b]`).join(", ")}${proxies.length ? " і параметр запуску" : ""}.`
      : "Щоб прибрати переклад, запустіть у Steam перевірку цілісності файлів гри: вона поверне файли, які переклад замінив.",
  ]);

  add("use", "Як увімкнути і прибрати", [
    first.separateLocale ? "У меню мов гри з'явиться окремий пункт «Українська», а англійська лишиться англійською. Лівий Alt+L перемикає між українською і мовою, вибраною перед нею." : null,
    first.play === "slot" ? `Переклад показується, коли в грі вибрано мову «${langUk(first.slot)}».` : null,
    !first.separateLocale && !["slot", "culture", "language"].includes(first.play) ? "Переклад з'являється сам, без налаштувань." : null,
    `Прибрати: запустіть ту саму програму («${SETUP_NAME}») і натисніть «Прибрати».`,
  ]);

  const warn = first.warnings || [];
  add("issues", "Відомі проблеми", [
    "[list]",
    warn.includes("antiCheat") ? "[*]У мережевих іграх з античитом BepInEx може заважати входу — грайте офлайн або приберіть переклад." : null,
    warn.includes("bitmapFonts") ? "[*]У шрифтах гри немає літер Ґ, Є, І, Ї: на їхньому місці будуть пропуски." : null,
    warn.includes("ownMonoMod") ? "[*]Поки переклад встановлено, моди гри зі Steam Workshop можуть не працювати." : null,
    proxies.length && "[*]Деякі антивіруси (кілька з десятків на VirusTotal) позначають файли BepInEx — проксі-бібліотеку запуску чи бібліотеку перехоплення коду. Це загальновідомі хибні спрацювання: ці файли є в кожному моді на BepInEx.",
    n.questions ? `[*]У перекладі ще є відкриті питання (${fmt(n.questions)}); їх буде виправлено в наступних версіях.` : null,
    "[/list]",
  ].filter((l, i, a) => !(l === "[list]" && a[i + 1] === "[/list]")));

  add("credits", "Автори і ліцензії", [
    info.authors ? `Переклад: ${plain(info.authors)}.` : null,
    first.thirdParty?.length ? `В архіві є сторонні вільні програми: ${first.thirdParty.map(plain).join(", ")}. Їхні ліцензії — у теці [b]licenses[/b] архіву.` : null,
    `Програма встановлення — частина LocaForge, вільної програми за ліцензією GNU GPL v3 або новішою. Вихідний код: [url=${SOURCE_URL}]${SOURCE_URL}[/url]`,
  ]);

  return {
    title: `Українська локалізація ${name}`.slice(0, 128),
    description: `Українізатор ${name}: ${fmt(n.translated)} рядків, версія ${info.version}. Встановлення однією програмою, прибирання — однією кнопкою.`,
    sections, variants: built.map((b) => b.variant || ""),
  };
}
