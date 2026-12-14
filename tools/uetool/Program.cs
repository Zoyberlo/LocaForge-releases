// LocaForge Unreal StringTable extractor — a thin CLI over CUE4Parse (MIT), the library FModel is built on.
// It reads a game's paks + IoStore (.utoc/.ucas), decompresses (Oodle/Zlib), decrypts (AES key if given),
// and pulls out UStringTable assets (the localization mechanism modern UE5 games use instead of .locres),
// emitting JSON: [{ file, ns, entries:[{key, source}] }]. LocaForge invokes it like it does UnityPy/oodle.exe.
//   uetool <gameDir> <ueVersionEnum> <aesKeyHexOrEmpty> <outJson>
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using Newtonsoft.Json;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Versions;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Assets.Exports.Internationalization;
using CUE4Parse.Compression;

static class Program
{
    static int Main(string[] args)
    {
        if (args.Length < 4)
        {
            Console.Error.WriteLine("usage: uetool <gameDir> <ueVersion> <aesKeyHexOrEmpty> <outJson>");
            return 2;
        }
        var gameDir = args[0];
        var verStr = args[1];
        var key = (args[2] == "-" || args[2] == "none") ? "" : args[2];
        var outJson = args[3];
        var game = Enum.TryParse<EGame>(verStr, out var g) ? g : EGame.GAME_UE5_LATEST;
        var oodleDll = args.Length > 4 ? args[4] : "";

        // Oodle is required to decompress modern IoStore/pak blocks. Prefer a game-shipped oo2core DLL (offline);
        // otherwise let CUE4Parse fetch its own oodle-data-shared.dll (one-time, cached).
        try
        {
            if (!string.IsNullOrEmpty(oodleDll) && oodleDll != "-" && File.Exists(oodleDll)) OodleHelper.Initialize(oodleDll);
            else Console.Error.WriteLine("no oodle dll passed — Oodle-compressed assets will fail");
        }
        catch (Exception e) { Console.Error.WriteLine("oodle init: " + e.Message); }

        var provider = new DefaultFileProvider(gameDir, SearchOption.AllDirectories, true, new VersionContainer(game));
        provider.Initialize();
        try { provider.SubmitKey(new FGuid(), new FAesKey(new byte[32])); } catch { /* mounts unencrypted containers */ }
        if (!string.IsNullOrEmpty(key))
        {
            try { provider.SubmitKey(new FGuid(), new FAesKey(key)); }
            catch (Exception e) { Console.Error.WriteLine("aes key: " + e.Message); }
        }

        bool IsLocPath(string p) =>
            p.Contains("Localiz", StringComparison.OrdinalIgnoreCase) ||
            p.Contains("StringTable", StringComparison.OrdinalIgnoreCase) ||
            p.Contains("/Local/", StringComparison.OrdinalIgnoreCase) ||
            Path.GetFileName(p).StartsWith("ST_", StringComparison.OrdinalIgnoreCase);

        var results = new List<object>();
        int scanned = 0, tables = 0, entryCount = 0;
        foreach (var path in provider.Files.Keys)
        {
            if (!path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
            if (!IsLocPath(path)) continue;
            scanned++;
            try
            {
                // NOTE: cooked UE5 packages need a `.usmap` mappings file to parse export properties (see README).
                // provider.MappingsContainer = new FileUsmapTypeMappingsProvider("game.usmap"); // when available
                var pkg = provider.LoadPackage(path);
                foreach (var exp in pkg.GetExports())
                {
                    if (exp is UStringTable st && st.StringTable?.KeysToEntries is { Count: > 0 } map)
                    {
                        var entries = map.Select(kv => new { key = kv.Key, source = kv.Value }).ToList();
                        results.Add(new { file = path, ns = st.StringTable.TableNamespace, entries });
                        tables++;
                        entryCount += entries.Count;
                    }
                }
            }
            catch { /* unparseable without mappings — skip */ }
        }

        File.WriteAllText(outJson, JsonConvert.SerializeObject(results));
        Console.Error.WriteLine($"RESULT scanned={scanned} tables={tables} entries={entryCount}");
        return 0;
    }
}
