// Registers all built-in contributions (the reference implementations) via the host SDK. Detectors are
// always registered synchronously (needed by analyze on both the CLI and the server, no server deps).
// Server-only services (translation providers, extractors, installers) are loaded lazily by the async
// registerBuiltins() so the CLI/analyze path never pulls in util/store/unreal modules.
import { unityClaim, unrealClaim, godotClaim, messiahClaim } from "../../detect/engine.mjs";
import { registerUnity } from "./unity.mjs";
import { registerUnreal } from "./unreal.mjs";
import { registerGodot } from "./godot.mjs";
import { registerMessiah } from "./messiah.mjs";

// Exposed to plugins as `host.builtins` so an override plugin can compose the built-in claim (decision 4).
export const builtins = { unityClaim, unrealClaim, godotClaim, messiahClaim };

/** Detectors only — safe for the CLI / analyze path (no server deps). */
export function registerBuiltinDetectors(host) {
  registerUnity(host);
  registerUnreal(host);
  registerGodot(host);
  registerMessiah(host);          // only names NetEase Messiah (Where Winds Meet) — nothing is read from it
}

/** Everything (detectors + providers/extractors/installers) — used by the server's full loadPlugins(). */
export async function registerBuiltins(host) {
  registerBuiltinDetectors(host);
  try {
    const svc = await import("./services.mjs");
    if (typeof svc.registerBuiltinServices === "function") svc.registerBuiltinServices(host);
  } catch (e) {
    host.log?.("built-in services unavailable: " + (e?.message || e));
  }
}
