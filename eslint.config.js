import js from "@eslint/js";
import globals from "globals";
import svelte from "eslint-plugin-svelte";

// Flat config (ESLint 9). Backend = Node ESM; GUI = browser Svelte. Python/Rust/build output are ignored.
export default [
  { ignores: ["**/node_modules/**", "dist/**", "gui/dist/**", "_legacy/**", "tools/repak/**", "gui/src-tauri/**", ".browser-data/**", "**/*.min.js", "**/*.bundle.js"] },
  js.configs.recommended,
  {
    files: ["**/*.mjs", "serve.mjs"],
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.node } },
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-empty": ["warn", { allowEmptyCatch: true }],
      "no-control-regex": "off",        // binary parsers (locres/pak) intentionally match \x00 terminators
      "preserve-caught-error": "off",   // ESLint 10 stylistic; not churning every throw to attach a cause
    },
  },
  {
    files: ["gui/**/*.js"],             // browser-side helpers (i18n, notify, api, main)
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.browser } },
    rules: { "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }] },
  },
  {
    files: ["gui/vite.config.js"],      // build tooling: runs in Node, not in the browser
    languageOptions: { globals: { ...globals.node } },
  },
  ...svelte.configs["flat/recommended"],
  {
    files: ["**/*.svelte"],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // rendered inline-SVG/HTML strings are trusted (our own icon set) — the a11y noise isn't actionable here
      "svelte/no-at-html-tags": "off",
      // our DYNAMIC {#each} lists are already keyed (files/rows/glossary); the rest iterate static arrays where a key is pointless
      "svelte/require-each-key": "off",
      "svelte/prefer-svelte-reactivity": "off",   // Svelte-5 API; this is Svelte 4 (plain Set + reassignment is correct here)
      "no-useless-assignment": "off",             // misfires on Svelte reactive `$:` re-entry (e.g. lastBump guard)
    },
  },
];
