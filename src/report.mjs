// Format the analysis result as a human-readable text report.
import { localeLabel } from "./detect/locale-names.mjs";
import { formatRecommendation } from "./detect/recommend.mjs";

// Colours only for a terminal: `locaforge game > report.txt` was full of escape codes (inventory 19); NO_COLOR is honoured.
let color = false;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const B = paint(1), DIM = paint(2), G = paint(32), Y = paint(33);

export function formatReport(a, { colors = !!process.stdout?.isTTY && !process.env.NO_COLOR } = {}) {
  color = colors;
  const L = [];
  L.push("");
  L.push(B("═══ LocaForge — game analysis ═══"));
  L.push(DIM(a.root));
  L.push("");

  // Engine
  L.push(B("Engine:") + ` ${a.engine.name} ` + DIM(`(confidence: ${a.engine.confidence})`));
  for (const e of a.engine.evidence) L.push("  • " + e);

  if (a.unity) {
    L.push("");
    L.push(B("Unity:"));
    L.push("  • version: " + (a.unity.version || "?"));
    L.push("  • backend: " + a.unity.scriptingBackend);
    if (a.unity.dataDir) L.push("  • data: " + a.unity.dataDir);
  }

  // Localization
  if (a.localization) {
    const loc = a.localization;
    L.push("");
    L.push(B("Localization:") + " " + loc.system);
    if (loc.evidence?.length) L.push("  • signals: " + loc.evidence.join(", "));
    L.push("  • storage: " + (loc.storage || "?"));
    if (loc.addressablesVersion) L.push("  • Addressables: " + loc.addressablesVersion);
    if (loc.locales?.length) {
      L.push("  • languages (" + loc.locales.length + "): " + loc.locales.map(localeLabel).join(", "));
      L.push("  • Ukrainian present: " + (loc.ukrainianPresent ? G("yes") : Y("no")));
    }
    if (loc.stringTables?.length) {
      L.push("  • string tables: " + loc.stringTables.join(", "));
    }
  }

  // Recommendation — the analysis carries structured flags; render them to prose here.
  const r = formatRecommendation(a.recommendation);
  L.push("");
  L.push(B("Recommendation:"));
  L.push("  " + r.summary);
  if (!r.supported) { L.push(""); return L.join("\n"); }

  for (const m of r.modes) {
    L.push("");
    const avail = m.available === false ? Y(" [limited]") : "";
    L.push("  " + B("▸ " + m.title) + avail);
    L.push("    tool: " + m.tool);
    L.push("    loader: " + m.loader);
    L.push("    + " + m.pros.join("; "));
    if (m.cons?.length) L.push("    − " + m.cons.join("; "));
    L.push("    fonts: " + m.fonts);
    if (m.note) L.push("    " + DIM(m.note));
  }

  if (r.caveats?.length) {
    L.push("");
    L.push(B("Caveats:"));
    for (const c of r.caveats) L.push("  ⚠ " + c);
  }
  L.push("");
  return L.join("\n");
}
