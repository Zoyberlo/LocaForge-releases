// Main analysis: engine → localization → recommendation, all via the plugin registry (so a plugin can add
// or override an engine). Built-in Unity/Unreal/Godot are registered as internal plugins; ensureBuiltins()
// makes that work on the CLI and before the server's full loadPlugins() has run.
import { ensureBuiltins } from "./plugins/load.mjs";
import { detectEngine, localizationFor, recommendFor } from "./plugins/registry.mjs";

export function analyze(root, { target = "uk" } = {}) {
  ensureBuiltins();
  const claim = detectEngine(root);                       // { engine, unity|unreal|godot }
  const facts = { root, target, ...claim };
  const localization = localizationFor(claim.engine.name, facts);
  const recommendation = recommendFor({ ...facts, localization });
  return { root, ...claim, localization, recommendation };
}
