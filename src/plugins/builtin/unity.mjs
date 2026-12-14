// Built-in Unity engine detector — registers via the same host SDK a user plugin uses (dogfooding).
import { unityClaim, quickUnity } from "../../detect/engine.mjs";
import { detectLocalization } from "../../detect/unity-localization.mjs";
import { recoUnity } from "../../detect/reco.mjs";

export function registerUnity(host) {
  host.registerEngineDetector({
    name: "Unity", priority: 0,
    detect: (root) => unityClaim(root),
    detectLocalization: (facts) => detectLocalization(facts.unity),
    recommend: (facts) => recoUnity(facts),
    quickDetect: (dir) => quickUnity(dir),
  });
}
