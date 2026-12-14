// Built-in Unreal engine detector.
import { unrealClaim, quickUnreal } from "../../detect/engine.mjs";
import { detectUnrealLocalization } from "../../detect/unreal-localization.mjs";
import { recoUnreal } from "../../detect/reco.mjs";

export function registerUnreal(host) {
  host.registerEngineDetector({
    name: "Unreal", priority: 0,
    detect: (root) => unrealClaim(root),
    detectLocalization: (facts) => detectUnrealLocalization(facts.unreal),
    recommend: (facts) => recoUnreal(facts),
    quickDetect: (dir) => quickUnreal(dir),
  });
}
