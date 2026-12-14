// Built-in detector for NetEase's Messiah engine (Where Winds Meet). It only names the engine: an Engine folder used to
// make such a game "Unreal". Nothing is extracted or installed — the recommendation says it isn't supported, and why.
import { messiahClaim, quickMessiah } from "../../detect/engine.mjs";
import { recoMessiah } from "../../detect/reco.mjs";

export function registerMessiah(host) {
  host.registerEngineDetector({
    name: "Messiah", label: "NetEase Messiah", priority: 0,
    detect: (root) => messiahClaim(root),
    detectLocalization: () => ({ system: "NetEase Messiah (.mpk)", storage: ".mpk packs", locales: [], ukrainianPresent: false, evidence: [] }),
    recommend: () => recoMessiah(),
    quickDetect: (dir) => quickMessiah(dir),
  });
}
