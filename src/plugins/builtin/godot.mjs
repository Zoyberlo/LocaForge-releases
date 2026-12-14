// Built-in Godot engine detector.
import { godotClaim, quickGodot } from "../../detect/engine.mjs";
import { detectGodotLocalization } from "../../detect/godot-localization.mjs";
import { recoGodot } from "../../detect/reco.mjs";

export function registerGodot(host) {
  host.registerEngineDetector({
    name: "Godot", priority: 0,
    detect: (root) => godotClaim(root),
    detectLocalization: (facts) => detectGodotLocalization(facts.godot),
    recommend: (facts) => recoGodot(facts),
    quickDetect: (dir) => quickGodot(dir),
  });
}
