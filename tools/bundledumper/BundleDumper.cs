// LocaForge Bundle Dumper — a BepInEx 5 (Mono) plugin. It hooks AssetBundle.LoadFromMemory(Async) and
// writes the byte[] the game passes in — which is ALREADY DECRYPTED (the game had to decrypt it to load it)
// — to BepInEx/loca_dump/*.bundle. LocaForge then parses those plain bundles offline with UnityPy. This is
// the runtime "AESDumpster-for-Unity" path from the research: it defeats any local AssetBundle crypto by
// grabbing the plaintext at the load boundary. Compiled at install time against the game's BepInEx +
// UnityEngine assemblies (see src/server/dumper.mjs). Mono games only (IL2CPP needs BepInEx 6 interop).
using System;
using System.IO;
using System.Reflection;
using System.Collections.Generic;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using UnityEngine;

namespace LocaForge {
    [BepInPlugin("locaforge.bundledumper", "LocaForge Bundle Dumper", "1.0.0")]
    public class BundleDumper : BaseUnityPlugin {
        internal static string DumpDir;
        internal static ManualLogSource Log;

        void Awake() {
            Log = Logger;
            DumpDir = Path.Combine(Paths.BepInExRootPath, "loca_dump");
            try { Directory.CreateDirectory(DumpDir); } catch { }
            new Harmony("locaforge.bundledumper").PatchAll();
            Logger.LogInfo("LocaForge BundleDumper active -> " + DumpDir);
        }

        internal static void Dump(byte[] data) {
            if (data == null || data.Length < 32) return;
            try {
                string name = "bundle_" + data.Length + "_" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".bundle";
                File.WriteAllBytes(Path.Combine(DumpDir, name), data);
            } catch (Exception e) { if (Log != null) Log.LogWarning("dump failed: " + e.Message); }
        }
    }

    // Patch every AssetBundle.LoadFromMemory / LoadFromMemoryAsync overload whose first arg is a byte[].
    [HarmonyPatch]
    class Patch_LoadFromMemory {
        static IEnumerable<MethodBase> TargetMethods() {
            foreach (var m in typeof(AssetBundle).GetMethods(BindingFlags.Public | BindingFlags.Static)) {
                var ps = m.GetParameters();
                if ((m.Name == "LoadFromMemory" || m.Name == "LoadFromMemoryAsync") && ps.Length > 0 && ps[0].ParameterType == typeof(byte[]))
                    yield return m;
            }
        }
        static void Prefix(byte[] binary) { BundleDumper.Dump(binary); }
    }
}
