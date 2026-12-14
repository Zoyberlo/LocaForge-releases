// Example OVERRIDE-DETECTION plugin (the reference for decision 4). It registers a Unity engine detector at
// a HIGHER priority than the built-in, composes the built-in claim via host.builtins.unityClaim, and tags
// the result — so this plugin's claim wins whenever Unity is detected. It contributes no localization or
// recommendation, so the app falls through to the built-in Unity localization + reco (proving the
// "override-detect-only plugin still uses the built-in downstream" path).
export function register(host) {
  host.registerEngineDetector({
    name: "Unity",
    priority: 100,          // > the built-in's 0 → its claim is tried first and wins
    override: true,
    detect(root) {
      const claim = host.builtins.unityClaim(root);   // reuse the built-in Unity detection…
      if (!claim) return null;                         // …only override when the built-in also claims Unity
      claim.engine = {
        ...claim.engine,
        confidence: "high",
        evidence: [...claim.engine.evidence, "patched by override-unity-detect"],
      };
      return claim;
    },
  });
}
