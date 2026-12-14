// Human-readable locale names (for the report) + target glyphs.
export const LOCALE_NAMES = {
  en: "English", fr: "Français", de: "Deutsch", es: "Español",
  "es-419": "Español (Latinoamérica)", "pt-BR": "Português (Brasil)", pt: "Português",
  ru: "Русский", uk: "Українська", pl: "Polski", it: "Italiano", tr: "Türkçe",
  ja: "日本語", ko: "한국어", "zh-Hans": "简体中文", "zh-Hant": "繁體中文", zh: "中文",
  cs: "Čeština", nl: "Nederlands", sv: "Svenska", fi: "Suomi", da: "Dansk",
  hu: "Magyar", ro: "Română", el: "Ελληνικά", th: "ไทย", vi: "Tiếng Việt",
  ar: "العربية", id: "Bahasa Indonesia",
};

export function localeLabel(code) {
  return LOCALE_NAMES[code] ? `${code} (${LOCALE_NAMES[code]})` : code;
}

// Letters absent from the Russian alphabet — must be checked in the font for Ukrainian.
export const UK_SPECIFIC_GLYPHS = ["і", "ї", "є", "ґ", "І", "Ї", "Є", "Ґ"];
