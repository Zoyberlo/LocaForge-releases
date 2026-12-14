// Single source of truth for the repository root. Every module that turns a relative path into an
// absolute one imports ROOT from here instead of recomputing `path.resolve(dirname(import.meta.url), …)`
// — one definition, and robust to a module being moved to a different depth (ROOT is resolved once here).
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
