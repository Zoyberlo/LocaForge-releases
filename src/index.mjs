#!/usr/bin/env node
// LocaForge CLI — analyzes a game and recommends how to localize it.
// Usage:
//   node src/index.mjs <game-path> [--json] [--out file.json] [--target uk]
import fs from "node:fs";
import { analyze } from "./analyze.mjs";
import { formatReport } from "./report.mjs";
import { isRussian, NO_RUSSIAN } from "./translate/russian.mjs";

function parseArgs(argv) {
  const args = { _: [], json: false, out: null, target: "uk" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--target") args.target = argv[++i];
    else if (a === "-h" || a === "--help") args.help = true;
    else args._.push(a);
  }
  return args;
}

const HELP = `LocaForge — game localization analysis (Unity, Unreal, Godot, games a plugin describes)

Usage:
  locaforge <game-folder-path> [options]

Options:
  --json            print the result as JSON
  --out <file>      write the JSON report to a file
  --target <code>   target language handed to the detectors (default: uk). The built-in ones
                    always check for Ukrainian; a plugin's detector may read it. Never Russian.
  -h, --help        this help

Example:
  locaforge "A:\\games\\steam\\steamapps\\common\\Windblown"

The commands for AI agents (extract, lines, apply, install, package…):
  locaforge help
`;

async function main() {
  // the commands for agents (roadmap G, ./agent/cli.mjs); a game folder alone is still the analysis below
  const { COMMANDS, run } = await import("./agent/cli.mjs");
  const argv = process.argv.slice(2);
  // a command's name first (a folder called "skill" is analyzed as ./skill); any other word that is neither a flag nor a
  // folder goes there too — an unknown command is the command's own refusal, not "path does not exist"
  if (COMMANDS.includes(argv[0]) || (argv[0] && !argv[0].startsWith("-") && !fs.existsSync(argv[0]))) {
    // stdout is the JSON answer only, and stderr is read by an agent too: the plugin loader's lines are for a person
    console.log = process.env.LOCAFORGE_CLI_VERBOSE ? (...a) => console.error(...a) : () => {};
    process.exitCode = await run(argv);
    // the loop is left to drain: an exit forced while Windows closes its handles is an assertion in libuv; a module that
    // holds a timer must not keep an agent waiting either
    setTimeout(() => process.exit(process.exitCode), 3000).unref();
    return;
  }
  const args = parseArgs(argv);
  if (args.help) { console.log(HELP); return; }

  const root = args._[0] || process.cwd();
  if (!fs.existsSync(root)) {
    console.error(`Path does not exist: ${root}`);
    process.exit(1);
  }
  if (isRussian(args.target)) {                         // the author's rule: never a Russian target (translate/russian.mjs)
    console.error(NO_RUSSIAN);
    process.exit(1);
  }

  const result = analyze(root, { target: args.target });

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify(result, null, 2), "utf8");
    console.error(`JSON report written: ${args.out}`);
  }

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatReport(result));
  }
}

main().catch((e) => { console.error(e?.message || e); process.exit(1); });
