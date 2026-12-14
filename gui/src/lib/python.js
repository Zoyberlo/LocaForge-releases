// Tools on demand for Unity games: Python (roadmap F1, src/server/python.mjs) and Cpp2IL for newer IL2CPP games
// (roadmap U2, src/server/cpp2il.mjs). An action that needs Python — finding a Unity game's text, installing, a player
// package, the Inspector — gets `{needPython: true}` from the server, or an error that starts with "NEED_PYTHON"; it
// calls `askPython()`. Finding the text of a Unity 6000.3+ IL2CPP game gets `{needCpp2il: true}`; it calls `askCpp2il()`.
// PythonDialog.svelte (mounted once in App) offers the one-click install of the tool asked for, and the promise resolves
// true once it is ready (the action then repeats itself), false when the user closes it (Python: the action stops;
// Cpp2IL: it goes on without — `noCpp2il`).
import { writable, get } from "svelte/store";

export const pythonAsk = writable(null);          // null | { promise, resolve, tool: "python" | "cpp2il" } — the open dialog

/** A server answer `{needPython: true}`, or an error / message that starts with "NEED_PYTHON" (util.mjs NEED_PYTHON). */
export function isNeedPython(x) {
  if (!x) return false;
  if (x.needPython === true) return true;
  return /^\s*NEED_PYTHON\b/.test(String(x.message ?? x.error ?? x));
}

/** Open the dialog for `tool` (a second ask while one is open gets the same answer). */
function askTool(tool) {
  const cur = get(pythonAsk);
  if (cur) return cur.promise;
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  pythonAsk.set({ promise, resolve, tool });
  return promise;
}

/** "Python is needed". */
export const askPython = () => askTool("python");
/** "This game needs Cpp2IL" (roadmap U2): true = downloaded, extract with it; false = extract without it. */
export const askCpp2il = () => askTool("cpp2il");

export function closePython(ready) {
  const cur = get(pythonAsk);
  pythonAsk.set(null);
  cur?.resolve(!!ready);
}
