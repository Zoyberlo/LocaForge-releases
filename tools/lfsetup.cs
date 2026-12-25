// LocaForge player installer: puts ONE game's translation into the game folder and takes it out again — without
// LocaForge, Node or Python on the player's PC (.NET Framework 4 ships with Windows 10/11). Built by LocaForge
// (src/package/installer.mjs) with the .NET Framework csc and shipped in every player package; reads package.json
// next to itself. Writes <game>\.locaforge\install.json — the same record LocaForge writes (src/install/record.mjs) —
// so removal takes away exactly what was added: our files, the originals we replaced (only over our own file), the
// .pck entries we patched (only while they still point at our bytes), our empty folders.
// Command line (LBK Launcher, tests): /S | /SILENT — no window; /uninstall; /DIR=<game folder> (also /INSTALLDIR=,
// /installpath=). Exit code 0 = done, 1 = error, 2 = cancelled / nothing to do. /render=<png>: draw the window into a
// picture (invisibly) and exit — how LocaForge's tests and docs look at it without a screenshot of the desktop.
// /steam=<folder>: Steam's folder instead of the registry's (tests: the game's art, the game found).
// C# 5 (the csc of .NET Framework): no string interpolation, no ?., no expression-bodied members.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

static class Setup
{
    const string RecordDir = ".locaforge";
    const string Format = "locaforge-install";

    static Dictionary<string, object> Pkg;
    static string PkgDir;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static bool Silent;
    static string SteamOverride;

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    [STAThread]
    static int Main(string[] args)
    {
        bool uninstall = false; string dir = null, render = null;
        foreach (string a in args)
        {
            string l = a.ToLowerInvariant();
            if (l == "/s" || l == "/silent" || l == "/verysilent") Silent = true;
            else if (l == "/uninstall") uninstall = true;
            else if (l.StartsWith("/dir=") || l.StartsWith("/installdir=") || l.StartsWith("/installpath=")) dir = a.Substring(a.IndexOf('=') + 1).Trim('"');
            else if (l.StartsWith("/render=")) render = a.Substring(8).Trim('"');
            else if (l.StartsWith("/steam=")) SteamOverride = a.Substring(7).Trim('"');
        }
        try { ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; } catch { }   // TLS 1.2 for GitHub
        PkgDir = AppDomain.CurrentDomain.BaseDirectory;
        try { Pkg = (Dictionary<string, object>)Json.DeserializeObject(File.ReadAllText(Path.Combine(PkgDir, "package.json"), Encoding.UTF8)); }
        catch { Pkg = null; }

        if (Silent)
        {
            Utf8Output();
            if (dir != null && Pkg == null && uninstall)   // LBK: the exe runs from the game folder for removal
            {
                try { string note = ChangedNote(Undo(dir)); if (note != null) Console.WriteLine(note); return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
            }
            if (Pkg == null) { Console.Error.WriteLine("package.json not found next to the installer"); return 1; }
            string game = dir ?? FindGame() ?? (Checks(PkgDir) ? PkgDir : null);
            if (game == null) { Console.Error.WriteLine("game folder not found; pass /DIR=<folder>"); return 1; }
            try
            {
                if (uninstall) { if (ReadRecord(game) == null) return 2; string note = ChangedNote(Undo(game)); if (note != null) Console.WriteLine(note); }
                else
                {
                    string w = BuildWarning(game);                  // the window shows it; here it goes to the log of who ran us
                    if (w != null) Console.WriteLine(w);
                    Install(game, delegate(string s) { Console.WriteLine(s); });
                }
                return 0;
            }
            catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
        }

        try { SetProcessDPIAware(); } catch { }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (Pkg == null)
        {
            MessageBox.Show("Розпакуйте архів повністю й запустіть програму з розпакованої теки: поруч із нею має бути файл package.json.",
                "Встановлення перекладу", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
        var form = new SetupForm(dir, uninstall);
        if (render != null)
        {
            form.Opacity = 0; form.ShowInTaskbar = false;
            form.Shown += delegate
            {
                using (var bmp = new Bitmap(form.Width, form.Height)) { form.DrawToBitmap(bmp, new Rectangle(0, 0, form.Width, form.Height)); bmp.Save(render); }
                form.Close();
            };
        }
        Application.Run(form);
        return form.ExitCode;
    }

    /** /S talks to the program that ran us through its pipes: always UTF-8. Without a console .NET takes the PC's ANSI code
     *  page (1251 on most Ukrainian PCs), and a reader of UTF-8 got a broken text (DEF-274). */
    static void Utf8Output()
    {
        try
        {
            var utf8 = new UTF8Encoding(false);
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true });
            Console.SetError(new StreamWriter(Console.OpenStandardError(), utf8) { AutoFlush = true });
        }
        catch { }                                               // no streams at all: nobody reads them
    }

    // ── package.json helpers ──
    internal static Dictionary<string, object> Obj(Dictionary<string, object> d, string k)
    {
        object v; return d != null && d.TryGetValue(k, out v) ? v as Dictionary<string, object> : null;
    }
    internal static string Str(Dictionary<string, object> d, string k)
    {
        object v; return d != null && d.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : null;
    }
    internal static List<object> Arr(Dictionary<string, object> d, string k)
    {
        object v;
        if (d == null || !d.TryGetValue(k, out v) || v == null) return new List<object>();
        var list = new List<object>(); foreach (object x in (IEnumerable)v) list.Add(x); return list;
    }
    internal static Dictionary<string, object> Game { get { return Obj(Pkg, "game"); } }
    internal static Dictionary<string, object> Tr { get { return Obj(Pkg, "translation"); } }
    internal static Dictionary<string, object> Inst { get { return Obj(Pkg, "install"); } }

    static string Abs(string root, string rel) { return Path.Combine(root, rel.Replace('/', Path.DirectorySeparatorChar)); }
    /** A path from package.json must stay inside its root — a crafted package can't write anywhere else. */
    static string Inside(string root, string rel)
    {
        string full = Path.GetFullPath(Abs(root, rel)), r = Path.GetFullPath(root).TrimEnd('\\') + "\\";
        if (!full.StartsWith(r, StringComparison.OrdinalIgnoreCase)) throw new Exception("unsafe path in the package: " + rel);
        return full;
    }
    static string Sha1(string file)
    {
        using (var s = File.OpenRead(file)) using (var h = SHA1.Create()) return BitConverter.ToString(h.ComputeHash(s)).Replace("-", "").ToLowerInvariant();
    }
    static string Sha1(byte[] b) { using (var h = SHA1.Create()) return BitConverter.ToString(h.ComputeHash(b)).Replace("-", "").ToLowerInvariant(); }
    static string Hex(byte[] b) { return BitConverter.ToString(b).Replace("-", "").ToLowerInvariant(); }
    static byte[] Unhex(string h) { var b = new byte[h.Length / 2]; for (int i = 0; i < b.Length; i++) b[i] = Convert.ToByte(h.Substring(i * 2, 2), 16); return b; }

    // ── finding the game ──
    /** Every path in game.check exists under `dir`: this is the game the package was made for. */
    internal static bool Checks(string dir)
    {
        if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return false;
        foreach (object c in Arr(Game, "check"))
        {
            string p = Abs(dir, Convert.ToString(c));
            if (!File.Exists(p) && !Directory.Exists(p)) return false;
        }
        return true;
    }

    /** Steam: the registry → libraryfolders.vdf → appmanifest_<appid>.acf → steamapps\common\<installdir>. Its build is
     *  BuildOf's to say, as for a folder chosen by hand. */
    internal static string FindGame()
    {
        string appid = Str(Game, "appid");
        if (appid == null || !Regex.IsMatch(appid, "^\\d+$")) return null;
        string steam = SteamDir();
        if (steam == null) return null;
        var libs = new List<string> { steam };
        try
        {
            string vdf = File.ReadAllText(Path.Combine(steam, "steamapps", "libraryfolders.vdf"));
            foreach (Match m in Regex.Matches(vdf, "\"path\"\\s+\"([^\"]+)\"")) libs.Add(m.Groups[1].Value.Replace("\\\\", "\\"));
        }
        catch { }
        foreach (string lib in libs)
        {
            string acf = Path.Combine(lib, "steamapps", "appmanifest_" + appid + ".acf");
            if (!File.Exists(acf)) continue;
            string text; try { text = File.ReadAllText(acf); } catch { continue; }   // Steam may be writing it
            Match d = Regex.Match(text, "\"installdir\"\\s+\"([^\"]+)\"");
            if (!d.Success) continue;
            string dir = Path.Combine(lib, "steamapps", "common", d.Groups[1].Value);
            if (Directory.Exists(dir)) return dir;
        }
        return null;
    }

    /** Steam's folder: the registry's SteamPath (/steam= for tests), or null. */
    static string SteamDir()
    {
        string steam = SteamOverride;
        if (steam == null) try { using (var k = Registry.CurrentUser.OpenSubKey("Software\\Valve\\Steam")) if (k != null) steam = Convert.ToString(k.GetValue("SteamPath")); } catch { }
        if (string.IsNullOrEmpty(steam)) return null;
        steam = steam.Replace('/', '\\');                  // the registry's "c:/program files (x86)/steam": shown as C:\…
        return steam.Length > 1 && steam[1] == ':' ? char.ToUpperInvariant(steam[0]) + steam.Substring(1) : steam;
    }

    /** The game's art from the player's OWN Steam — the package carries nothing of the game's: Steam's library cache keeps
     *  each game's wide picture and logo, appcache\librarycache\<appid>\<hash>\library_hero.jpg / logo.png (Steam since
     *  2024; the newest file when there are several) or <appid>_library_hero.jpg / <appid>_logo.png (before). null when
     *  there is none, or it can't be read (the window then has no banner). */
    internal static Image SteamArt(string name)
    {
        string appid = Str(Game, "appid"), steam = SteamDir();
        if (appid == null || !Regex.IsMatch(appid, "^\\d+$") || steam == null) return null;
        string cache = Path.Combine(steam, "appcache", "librarycache");
        var files = new List<FileInfo>();
        try { string d = Path.Combine(cache, appid); if (Directory.Exists(d)) foreach (string f in Directory.GetFiles(d, name, SearchOption.AllDirectories)) files.Add(new FileInfo(f)); } catch { }
        files.Sort(delegate(FileInfo a, FileInfo b) { return b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc); });
        files.Add(new FileInfo(Path.Combine(cache, appid + "_" + name)));
        foreach (FileInfo f in files)
        {
            try
            {
                if (!f.Exists || f.Length > (16 << 20)) continue;
                using (var ms = new MemoryStream(File.ReadAllBytes(f.FullName))) using (var img = Image.FromStream(ms)) return new Bitmap(img);
            }
            catch { }
        }
        return null;
    }

    /** The installed Steam build of the game in `dir`, wherever the folder came from (found, "Змінити…", /DIR=): a Steam
     *  game lives in <library>\steamapps\common\<installdir>, and <library>\steamapps\appmanifest_<appid>.acf names that
     *  installdir and its buildid. null when the folder isn't such a game (another store, a copy elsewhere). */
    internal static string BuildOf(string dir)
    {
        string appid = Str(Game, "appid");
        if (string.IsNullOrEmpty(dir) || appid == null || !Regex.IsMatch(appid, "^\\d+$")) return null;
        try
        {
            var game = new DirectoryInfo(Path.GetFullPath(dir));
            DirectoryInfo common = game.Parent, steamapps = common == null ? null : common.Parent;
            if (steamapps == null || !common.Name.Equals("common", StringComparison.OrdinalIgnoreCase)
                || !steamapps.Name.Equals("steamapps", StringComparison.OrdinalIgnoreCase)) return null;
            string acf = Path.Combine(steamapps.FullName, "appmanifest_" + appid + ".acf");
            if (!File.Exists(acf)) return null;
            string text = File.ReadAllText(acf);
            Match d = Regex.Match(text, "\"installdir\"\\s+\"([^\"]+)\""), b = Regex.Match(text, "\"buildid\"\\s+\"(\\d+)\"");
            return d.Success && b.Success && d.Groups[1].Value.Equals(game.Name, StringComparison.OrdinalIgnoreCase) ? b.Groups[1].Value : null;
        }
        catch { return null; }
    }

    /** The warning when the player's build isn't the one the text was extracted from (null when it is, or unknown). */
    internal static string BuildWarning(string dir)
    {
        string want = Str(Game, "build"), have = BuildOf(dir);
        return want != null && have != null && want != have
            ? "Переклад зроблено для іншої версії гри (збірка " + want + ", у вас " + have + "). Частина тексту може лишитися англійською." : null;
    }

    internal static bool LbkInstalled(string game)
    {
        return File.Exists(Path.Combine(game, ".lbk-translation.json")) || Directory.Exists(Path.Combine(game, ".lbk-backup"));
    }

    // ── the record ──
    internal static Dictionary<string, object> ReadRecord(string game)
    {
        try
        {
            var r = (Dictionary<string, object>)Json.DeserializeObject(File.ReadAllText(Path.Combine(game, RecordDir, "install.json"), Encoding.UTF8));
            return r != null && Str(r, "format") == Format ? r : null;
        }
        catch { return null; }
    }
    static void WriteRecord(string game, Rec rec)
    {
        var d = new Dictionary<string, object>();
        d["format"] = Format; d["version"] = 1; d["by"] = "player-installer"; d["at"] = DateTime.UtcNow.ToString("o");
        var meta = new Dictionary<string, object>();
        meta["package"] = Str(Pkg, "id"); meta["version"] = Str(Tr, "version"); meta["game"] = Str(Game, "name");
        d["meta"] = meta;
        d["created"] = rec.Created; d["replaced"] = rec.Replaced; d["ours"] = rec.Ours;
        d["dirs"] = rec.Dirs; d["owned"] = rec.Owned; d["keepIfForeign"] = rec.KeepIfForeign; d["patches"] = rec.Patches;
        if (rec.CheckCreated) d["checkCreated"] = true;
        if (rec.RuntimeOutput.Count > 0) d["runtimeOutput"] = rec.RuntimeOutput;
        if (rec.Partial) d["partial"] = true;
        SaveRecord(game, d);
    }
    static void SaveRecord(string game, Dictionary<string, object> d)
    {
        Directory.CreateDirectory(Path.Combine(game, RecordDir));
        // whole or not at all: a run cut off mid-write must not leave half a record (it would read as none)
        string f = Path.Combine(game, RecordDir, "install.json"), tmp = f + ".tmp";
        File.WriteAllText(tmp, Json.Serialize(d), new UTF8Encoding(false));
        if (!File.Exists(f)) File.Move(tmp, f);
        else try { File.Replace(tmp, f, null); } catch (IOException) { File.Delete(f); File.Move(tmp, f); }
    }

    /** dirs sorted; `owned` = the top-level folders we make (removal takes them whole); a created file in one of them
     *  needs no hash (the folder goes whole) — unless `checkCreated` (a described game's slot files): then a folder we made
     *  is ours only while it holds nothing but our files, and each keeps its hash (record.mjs, DEF-132 / DEF-140). */
    static void Finish(Rec rec)
    {
        rec.Dirs.Sort(StringComparer.Ordinal);
        rec.Owned.Clear();
        foreach (string d in rec.Dirs) if (!d.Contains("/")) rec.Owned.Add(d);
        if (!rec.CheckCreated) foreach (string c in rec.Created) if (rec.Owned.Contains(c.Split('/')[0])) rec.Ours.Remove(c);
    }

    /** A player's read-only file is written over: its read-only bit cleared first (a copy over it threw), the backup keeps
     *  the bit and the removal puts it back with the file (record.mjs `writable`, DEF-131 / DEF-140). */
    static void Writable(string p)
    {
        try { if (File.Exists(p)) { var a = File.GetAttributes(p); if ((a & FileAttributes.ReadOnly) != 0) File.SetAttributes(p, a & ~FileAttributes.ReadOnly); } } catch { }
    }
    /** A folder deleted whole, read-only files in it too (a backup of a read-only original is read-only: Directory.Delete
     *  refused it, and the record stayed — the game read as translated after its removal). */
    static void DeleteTree(string dir)
    {
        if (!Directory.Exists(dir)) return;
        foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) Writable(f);
        Directory.Delete(dir, true);
    }

    /** Partial = a run that has not finished (DEF-42): written before its first change, so a run cut off — the window
     *  closed, the PC switched off — is taken out by the next run or a removal; the final record drops the flag. */
    internal static bool IsPartial(Dictionary<string, object> r) { object v; return r != null && r.TryGetValue("partial", out v) && v is bool && (bool)v; }

    // tests only (LOCAFORGE_SETUP_STOP=<point>): stop dead there, as a closed window or a switched-off PC would — no
    // catch, no finally runs. `s` is flushed first, so the bytes written so far are on disk.
    static readonly string StopAt = Environment.GetEnvironmentVariable("LOCAFORGE_SETUP_STOP");
    static void Stop(string point, Stream s = null) { if (StopAt != point) return; if (s != null) s.Flush(); Environment.Exit(9); }

    class Rec
    {
        public List<string> Created = new List<string>(), Replaced = new List<string>(), Dirs = new List<string>(), Owned = new List<string>(), KeepIfForeign = new List<string>(), RuntimeOutput = new List<string>();
        public Dictionary<string, object> Ours = new Dictionary<string, object>();
        public List<object> Patches = new List<object>();
        public bool Partial, CheckCreated;
    }

    // ── install ──
    /** A part of the package the player's game may already have (package.json `install.groups`). */
    class Group
    {
        public List<string> Paths = new List<string>();
        public bool Skip;          // its `skipIfPresent` marker is in the game: the part is left alone
        public string Note;        // `skipNote`: why, told to the player when the part is left out (the separate locale's plugin)
        public bool Told;
    }

    /** Install into `game`; `say` = progress and notes. → the notes the player should still see when it is done (a part
     *  left out and why) — the window shows them under «Готово!», /S has printed them through `say`. */
    internal static List<string> Install(string game, Action<string> say)
    {
        game = Path.GetFullPath(game);
        if (!Checks(game)) throw new Exception("Це не тека гри «" + Str(Game, "name") + "»: у ній немає потрібних файлів.");
        if (LbkInstalled(game)) throw new Exception("Цю гру вже перекладено через LBK Launcher. Спершу приберіть той переклад у LBK.");
        if (ReadRecord(game) != null) { say("Прибираю попередню версію перекладу…"); Undo(game); }
        PckDirs.Clear(); PckLens.Clear(); PendingReads.Clear();   // each run plans from the .pck as it is now: a second
                                                                  // install in one window (Оновити, a retry) used a stale size
        var rec = new Rec { Partial = true };
        var notes = new List<string>();
        foreach (object k in Arr(Inst, "keepIfForeign")) rec.KeepIfForeign.Add(Convert.ToString(k));
        // under a keepIfForeign prefix, BepInEx's / our mods' own runtime output (BepInEx.cfg): it goes with our folder (DEF-140)
        foreach (object k in Arr(Inst, "runtimeOutput")) rec.RuntimeOutput.Add(Convert.ToString(k));
        // the game never rewrites the files we add (a described game's slot files): a created one gets its hash too, so a
        // removal leaves it once a game update brought that very file (record.mjs `checkCreated`, DEF-40)
        object cc; bool checkCreated = Inst.TryGetValue("checkCreated", out cc) && cc is bool && (bool)cc;
        rec.CheckCreated = checkCreated;
        var made = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var backedUp = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            // groups: a part the game already has (another mod's BepInEx, a config the player edited) is not touched;
            // a file belongs to the FIRST group whose paths match (XUnity's DLL in BepInEx\core is XUnity's)
            var groups = new List<Group>();
            foreach (object go in Arr(Inst, "groups"))
            {
                var g = go as Dictionary<string, object>;
                string marker = Str(g, "skipIfPresent");
                var grp = new Group { Note = Str(g, "skipNote") };
                grp.Skip = marker != null && (File.Exists(Abs(game, marker)) || Directory.Exists(Abs(game, marker)));
                foreach (object p in Arr(g, "paths")) grp.Paths.Add(Convert.ToString(p));
                groups.Add(grp);
            }
            // the plan first, nothing touched yet: the files that go in, which of them replace the game's, the folders to
            // make, each .pck patch's undo data. It is the record (`partial`) BEFORE the first change: a run cut off after
            // that is taken out by the next run or a removal, whatever it had done (DEF-42 — the record came only at the
            // end, and the next run backed our files up as the game's "originals")
            var copy = new List<Dictionary<string, object>>();
            var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (object fo in Arr(Inst, "files"))
            {
                var f = fo as Dictionary<string, object>;
                string rel = Str(f, "path");
                bool skip = false;
                foreach (var g in groups)
                {
                    if (!Covered(rel, g.Paths)) continue;
                    skip = g.Skip;
                    // a part left out that the player would miss (the menu's «Українська»): said once, kept for the end
                    if (skip && !string.IsNullOrEmpty(g.Note) && !g.Told) { g.Told = true; say(g.Note); notes.Add(g.Note); }
                    break;
                }
                if (skip) continue;
                string dst = Inside(game, rel);
                MissingDirs(game, Path.GetDirectoryName(dst), dirs);
                bool there = File.Exists(dst);
                if (there) rec.Replaced.Add(rel); else rec.Created.Add(rel);
                if (there || checkCreated) rec.Ours[rel] = Str(f, "sha1");
                copy.Add(f);
            }
            var patches = new List<Dictionary<string, object>>();
            foreach (object po in Arr(Inst, "patches")) { var p = po as Dictionary<string, object>; patches.Add(p); rec.Patches.Add(PlanPatch(game, p)); }
            rec.Dirs.AddRange(dirs);
            Finish(rec);
            WriteRecord(game, rec);

            foreach (string rel in rec.Replaced)
            {
                string bak = Inside(Path.Combine(game, RecordDir, "backup"), rel);
                Directory.CreateDirectory(Path.GetDirectoryName(bak));
                // whole or not at all: a backup cut off half-way would be put back over the original by the removal
                File.Copy(Inside(game, rel), bak + ".tmp", true);
                if (File.Exists(bak)) { Writable(bak); File.Delete(bak); }   // a read-only one a cut-off run left
                File.Move(bak + ".tmp", bak);
                backedUp.Add(rel);
            }
            int n = 0;
            foreach (var f in copy)
            {
                string rel = Str(f, "path");
                string src = Inside(Path.Combine(PkgDir, "files"), rel), dst = Inside(game, rel);
                EnsureDir(game, Path.GetDirectoryName(dst), made);
                Writable(dst);
                File.Copy(src, dst, true);
                if (Sha1(dst) != Str(f, "sha1")) throw new Exception("Файл не записався правильно: " + rel);
                Stop("file" + ++n);
                if (n % 20 == 0) say("Копіюю файли… " + n + " / " + copy.Count);
            }
            for (int i = 0; i < patches.Count; i++) ApplyPatch(game, patches[i], rec.Patches[i] as Dictionary<string, object>, i + 1, say);
            VerifyPatches();
            foreach (object fo in Arr(Inst, "fetch")) Fetch(game, fo as Dictionary<string, object>, rec, made, say);
            rec.Partial = false;
            Finish(rec);
            WriteRecord(game, rec);
            return notes;
        }
        catch
        {
            // the install failed half-way: take out what it put in — a .pck patch too, even one stopped half-way. An
            // original goes back only from a backup this run made
            var dirsMade = new List<string>(rec.Dirs); dirsMade.AddRange(made);
            var replaced = rec.Replaced.FindAll(r => backedUp.Contains(r));
            try { UndoRec(game, rec.Created, replaced, rec.Ours, dirsMade, new List<string>(), rec.KeepIfForeign, rec.Patches, true, true, null, checkCreated, rec.RuntimeOutput); } catch { }
            throw;
        }
    }

    static bool Covered(string rel, List<string> prefixes)
    {
        foreach (string p in prefixes) if (p.EndsWith("/") ? rel.StartsWith(p, StringComparison.OrdinalIgnoreCase) : string.Equals(rel, p, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    /** The folders EnsureDir would make for `dir`, into `into` (relative, '/') — nothing is made. */
    static void MissingDirs(string game, string dir, HashSet<string> into)
    {
        for (string cur = dir; cur != null && cur.Length > game.Length && !Directory.Exists(cur); cur = Path.GetDirectoryName(cur))
            into.Add(cur.Substring(game.Length).TrimStart('\\').Replace('\\', '/'));
    }

    static void EnsureDir(string game, string dir, HashSet<string> made)
    {
        var missing = new List<string>();
        for (string cur = dir; cur != null && cur.Length > game.Length && !Directory.Exists(cur); cur = Path.GetDirectoryName(cur)) missing.Add(cur);
        missing.Reverse();
        foreach (string m in missing) { Directory.CreateDirectory(m); made.Add(m.Substring(game.Length).TrimStart('\\').Replace('\\', '/')); }
    }

    /** A file the package may not carry (a font's licence): download it on the player's PC, unpack one member with
     *  Windows' tar (bsdtar reads 7z), copy it in. Failing is not fatal — the game still works, maybe with boxes. */
    static void Fetch(string game, Dictionary<string, object> f, Rec rec, HashSet<string> made, Action<string> say)
    {
        string rel = Str(f, "path"), url = Str(f, "url"), member = Str(f, "member") ?? rel;
        string dst = Inside(game, rel);
        if (File.Exists(dst)) return;                           // the player already has it
        if (url == null || !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return;
        string tmp = Path.Combine(Path.GetTempPath(), "lfsetup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tmp);
        try
        {
            string archive = Path.Combine(tmp, "download");
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.UserAgent = "LocaForge-setup";
            using (var resp = req.GetResponse())
            using (var input = resp.GetResponseStream())
            using (var output = File.Create(archive))
            {
                long total = resp.ContentLength, got = 0; var buf = new byte[1 << 16]; int r, last = -1;
                while ((r = input.Read(buf, 0, buf.Length)) > 0)
                {
                    output.Write(buf, 0, r); got += r;
                    int pct = total > 0 ? (int)(got * 100 / total) : -1;
                    if (pct != last && pct >= 0) { last = pct; say("Завантажую шрифт… " + pct + "%"); }
                }
            }
            // a pinned archive (DEF-250) that arrives different is not unpacked: a font from elsewhere never lands in the game
            string sha = Str(f, "sha256");
            if (sha != null)
            {
                string got;
                using (var h = SHA256.Create()) using (var fs = File.OpenRead(archive)) got = BitConverter.ToString(h.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
                if (got != sha.ToLowerInvariant()) { say("Шрифт завантажився не той, що очікувався, — його не встановлено. Текст TextMeshPro може показувати квадрати."); return; }
            }
            say("Розпаковую шрифт…");
            var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "tar.exe"), "-xf \"" + Path.GetFileName(archive) + "\" \"" + member + "\"");
            psi.WorkingDirectory = tmp;   // tar reads its command line in the PC's ANSI page: no user name of the temp folder in it (DEF-287)
            psi.UseShellExecute = false; psi.CreateNoWindow = true;
            using (var p = Process.Start(psi)) p.WaitForExit();
            string got2 = Abs(tmp, member);
            if (!File.Exists(got2)) { say("Шрифт не розпакувався — текст TextMeshPro може показувати квадрати."); return; }
            // into the record before the copy (DEF-42)
            var more = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            MissingDirs(game, Path.GetDirectoryName(dst), more);
            foreach (string m in more) if (!rec.Dirs.Contains(m)) rec.Dirs.Add(m);
            rec.Created.Add(rel);
            WriteRecord(game, rec);
            EnsureDir(game, Path.GetDirectoryName(dst), made);
            File.Copy(got2, dst);
        }
        catch (Exception e) { say("Шрифт не завантажився (" + e.Message + ") — текст TextMeshPro може показувати квадрати."); }
        finally { try { Directory.Delete(tmp, true); } catch { } }
    }

    // ── Godot: one .pck entry pointed at our bytes appended at the end (byte-exact undo) ──
    // The undo data goes into the record BEFORE the .pck is touched: a write that stops half-way or a read-back that
    // fails is then rolled back by Install's catch (it used to know of a patch only once it had succeeded — the .pck
    // stayed changed, with no record to remove it by).
    // A package can patch many entries of one .pck (an ink story: one per scene — Until Then's ~1 000 of 211 483 entries):
    // its directory is read once per run (a removal forgets it), and the read-back — the .pck parsed again, each patched
    // entry's bytes checked — runs once after all patches (VerifyPatches), not after each one.
    static readonly Dictionary<string, Pck> PckDirs = new Dictionary<string, Pck>(StringComparer.OrdinalIgnoreCase);
    static readonly List<string[]> PendingReads = new List<string[]>();   // { pck, entry, sha1 }
    static readonly Dictionary<string, long> PckLens = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);   // planned sizes
    static int PatchN;
    /** A patch's undo data, worked out before anything is written — it goes into the record first (DEF-42): where the
     *  entry points now, its MD5 (DEF-41), the .pck's size before and after. Several patches of one .pck follow each
     *  other: the planned size and the cached directory move on with each. A damaged package fails here, untouched. */
    static Dictionary<string, object> PlanPatch(string game, Dictionary<string, object> p)
    {
        if (Str(p, "kind") != "godot-pck-entry") throw new Exception("unknown patch kind: " + Str(p, "kind"));
        string pck = Inside(game, Str(p, "pck")), entry = Str(p, "entry");
        byte[] data = File.ReadAllBytes(Inside(PkgDir, Str(p, "data")));
        if (Sha1(data) != Str(p, "sha1")) throw new Exception("пакет пошкоджено: " + Str(p, "data"));
        Pck dir;
        if (!PckDirs.TryGetValue(pck, out dir)) { dir = Pck.Read(pck); if (dir != null) PckDirs[pck] = dir; }
        if (dir == null) throw new Exception("Не вдалося прочитати " + Path.GetFileName(pck) + " (зашифрований або інший формат).");
        Pck.Entry e = dir.Find(entry);
        if (e == null) throw new Exception("У " + Path.GetFileName(pck) + " немає " + entry + " — це інша версія гри.");
        long origSize;
        if (!PckLens.TryGetValue(pck, out origSize)) origSize = new FileInfo(pck).Length;
        long newRel = dir.Version >= 2 ? origSize - dir.FileBase : origSize;
        // the entry's MD5 too, to the new bytes' (src/godot/pck.mjs, DEF-01): Godot 4.1 doesn't check it, but a tool that
        // verifies a .pck (gdsdecomp) refuses a stale one; the old one goes into the record (DEF-41)
        byte[] newMd5;
        using (var h = MD5.Create()) newMd5 = h.ComputeHash(data);
        var u = new Dictionary<string, object>();
        u["kind"] = "godot-pck-entry"; u["pck"] = Str(p, "pck"); u["entry"] = entry; u["dirPos"] = e.DirPos;
        u["offset"] = e.RelOffset; u["size"] = e.Size; u["newOffset"] = newRel; u["newSize"] = (long)data.Length;
        u["origSize"] = origSize; u["newTotal"] = origSize + data.Length;
        u["md5"] = Hex(e.Md5); u["newMd5"] = Hex(newMd5);
        PckLens[pck] = origSize + data.Length;
        e.RelOffset = newRel; e.Offset = dir.Version >= 2 ? dir.FileBase + newRel : newRel; e.Size = data.Length; e.Md5 = newMd5;   // the plan moves on
        return u;
    }

    /** Append the patch's bytes and point its entry at them — `u` = its planned undo data (PlanPatch). `n` = its number. */
    static void ApplyPatch(string game, Dictionary<string, object> p, Dictionary<string, object> u, int n, Action<string> say)
    {
        string pck = Inside(game, Str(u, "pck"));
        byte[] data = File.ReadAllBytes(Inside(PkgDir, Str(p, "data")));
        if (data.LongLength != Convert.ToInt64(u["newSize"])) throw new Exception("пакет пошкоджено: " + Str(p, "data"));
        if (PatchN++ % 50 == 0) say("Вписую переклад у " + Path.GetFileName(pck) + "…" + (PatchN > 1 ? " " + PatchN : ""));
        var fields = new byte[32];                               // offset · size · MD5, written at once
        BitConverter.GetBytes(Convert.ToInt64(u["newOffset"])).CopyTo(fields, 0);
        BitConverter.GetBytes(data.LongLength).CopyTo(fields, 8);
        Unhex(Str(u, "newMd5")).CopyTo(fields, 16);
        using (var fs = new FileStream(pck, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            if (fs.Length != Convert.ToInt64(u["origSize"])) throw new Exception(Path.GetFileName(pck) + " змінився під час встановлення.");
            fs.Seek(0, SeekOrigin.End); fs.Write(data, 0, data.Length);
            Stop("patch" + n + "-half", fs);
            fs.Seek(Convert.ToInt64(u["dirPos"]), SeekOrigin.Begin); fs.Write(fields, 0, 32);
        }
        Stop("patch" + n);
        PendingReads.Add(new[] { pck, Str(u, "entry"), Str(p, "sha1") });
    }

    /** The read-back of every patch of this run: each .pck parsed again, each patched entry read through it. A failure
     *  throws — Install's catch then takes every patch out (their undo data is in the record already). */
    static void VerifyPatches()
    {
        var parsed = new Dictionary<string, Pck>(StringComparer.OrdinalIgnoreCase);
        foreach (string[] r in PendingReads)
        {
            Pck back;
            if (!parsed.TryGetValue(r[0], out back)) { back = Pck.Read(r[0]); parsed[r[0]] = back; }
            Pck.Entry be = back == null ? null : back.Find(r[1]);
            if (be == null || Sha1(Pck.ReadEntry(r[0], be)) != r[2]) throw new Exception("Переклад у " + Path.GetFileName(r[0]) + " не читається назад.");
        }
        PendingReads.Clear();
    }

    /** `loose` = a run that did not finish: a failed install taking its own patch out at once, or a record left
     *  `partial` by a run cut off (DEF-42). Its .pck may hold the patch, half of it or none of it yet — so it is put back
     *  whatever its entry holds, while the .pck's size is within this patch's (a write only appended; a game update's
     *  .pck is another size, and a patch not applied yet left it smaller). → false = left as it is: the game changed it. */
    static bool UndoPatch(string game, Dictionary<string, object> u, bool loose)
    {
        string pck = Inside(game, Str(u, "pck"));
        PckDirs.Remove(pck); PckLens.Remove(pck); PendingReads.RemoveAll(r => string.Equals(r[0], pck, StringComparison.OrdinalIgnoreCase));
        if (!File.Exists(pck)) return true;
        long dirPos = Convert.ToInt64(u["dirPos"]), newTotal = Convert.ToInt64(u["newTotal"]), origSize = Convert.ToInt64(u["origSize"]);
        using (var fs = new FileStream(pck, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            if (loose) { if (fs.Length < origSize) return true; if (fs.Length > newTotal) return false; }
            else
            {
                // only while the .pck is still the one we patched: after a game update (or "verify files") it is the
                // game's new file — truncating it at the old size would break the game
                if (fs.Length != newTotal) return false;
                var cur = new byte[16]; fs.Seek(dirPos, SeekOrigin.Begin); fs.Read(cur, 0, 16);
                if (BitConverter.ToInt64(cur, 0) != Convert.ToInt64(u["newOffset"]) || BitConverter.ToInt64(cur, 8) != Convert.ToInt64(u["newSize"])) return false;
            }
            fs.Seek(dirPos, SeekOrigin.Begin);
            fs.Write(BitConverter.GetBytes(Convert.ToInt64(u["offset"])), 0, 8); fs.Write(BitConverter.GetBytes(Convert.ToInt64(u["size"])), 0, 8);
            string md5 = Str(u, "md5");                                  // records from before DEF-41 have none: the MD5 was never changed
            if (md5 != null && md5.Length == 32) fs.Write(Unhex(md5), 0, 16);
            fs.SetLength(origSize);
        }
        return true;
    }

    // ── removal ──
    /** Remove the recorded install → what the game changed since (an update) and so stays as it is (DEF-44). */
    internal static List<string> Undo(string game)
    {
        game = Path.GetFullPath(game);
        var r = ReadRecord(game);
        if (r == null) return new List<string>();
        var created = new List<string>(); foreach (object x in Arr(r, "created")) created.Add(Convert.ToString(x));
        var replaced = new List<string>(); foreach (object x in Arr(r, "replaced")) replaced.Add(Convert.ToString(x));
        var dirs = new List<string>(); foreach (object x in Arr(r, "dirs")) dirs.Add(Convert.ToString(x));
        var owned = new List<string>(); foreach (object x in Arr(r, "owned")) owned.Add(Convert.ToString(x));
        var keep = new List<string>(); foreach (object x in Arr(r, "keepIfForeign")) keep.Add(Convert.ToString(x));
        object cc; bool checkCreated = r.TryGetValue("checkCreated", out cc) && cc is bool && (bool)cc;
        var runtime = new List<string>(); foreach (object x in Arr(r, "runtimeOutput")) runtime.Add(Convert.ToString(x));
        return UndoRec(game, created, replaced, Obj(r, "ours") ?? new Dictionary<string, object>(), dirs, owned, keep, Arr(r, "patches"), false, IsPartial(r), r, checkCreated, runtime);
    }

    /** What the player is told when a removal left files the game changed since — the window and /S say it (DEF-44). */
    internal static string ChangedNote(List<string> changed)
    {
        if (changed == null || changed.Count == 0) return null;
        return "Гра змінила " + (changed.Count == 1 ? "цей файл" : "ці файли") + " після встановлення перекладу (мабуть, оновлення), тож " +
            (changed.Count == 1 ? "його" : "їх") + " лишено як є: " + string.Join(", ", changed.GetRange(0, Math.Min(3, changed.Count)).ToArray()) +
            (changed.Count > 3 ? " і ще " + (changed.Count - 3) : "") + ".";
    }

    /** `record` = the record a removal read: when the removal can't finish, it is cut down to what is left (KeepLeft).
     *  null for an install's rollback (its `partial` record stays as it is for the next run). */
    static List<string> UndoRec(string game, List<string> created, List<string> replaced, Dictionary<string, object> ours,
        List<string> dirs, List<string> owned, List<string> keep, List<object> patches, bool rollback, bool partial, Dictionary<string, object> record, bool checkCreated, List<string> runtime)
    {
        // a run that did not finish (a rollback, a `partial` record): a file may be ours only half-way — the hash checks
        // that keep what an update brought since would keep that half, so they are off (DEF-42)
        bool loose = rollback || partial;
        var mine = new HashSet<string>(created, StringComparer.OrdinalIgnoreCase);
        if (!rollback)
        {
            // a running game holds its loaded DLLs and open files: then nothing is touched (DEF-39)
            var busy = InUse(game, mine, replaced, checkCreated ? new List<string>() : owned, keep, patches, runtime);   // checkCreated: the rest of a folder we made stays
            if (busy.Count > 0)
                throw new IOException("Гра користується файлами перекладу (" + string.Join(", ", busy.GetRange(0, Math.Min(3, busy.Count)).ToArray()) +
                    (busy.Count > 3 ? ", …" : "") + "). Нічого не змінено.");
        }
        bool failed = false;
        var changed = new List<string>();                       // what the game changed since: left as it is (DEF-44)
        // what a removal that can't finish leaves, for the record it keeps (KeepLeft)
        var leftPatches = new bool[patches.Count];
        var leftCreated = new List<string>(); var leftReplaced = new List<string>();
        for (int i = patches.Count - 1; i >= 0; i--)
        {
            // a rollback goes on past a patch it can't put back (the rest still comes out); a removal stops there, the
            // files untouched — that patch and the ones before it stay in the record (one .pck's come out last first)
            var u = patches[i] as Dictionary<string, object>;
            if (rollback) { try { UndoPatch(game, u, true); } catch { } continue; }
            try
            {
                if (UndoPatch(game, u, partial)) continue;
                leftPatches[i] = true;
                if (!changed.Contains(Str(u, "pck"))) changed.Add(Str(u, "pck"));
            }
            catch (Exception e)
            {
                if (!(e is IOException) && !(e is UnauthorizedAccessException)) throw;
                for (int j = 0; j <= i; j++) leftPatches[j] = true;
                KeepLeft(game, record, created, replaced, patches, leftPatches);
                throw Unfinished();
            }
        }
        foreach (string top in owned)                           // our folders go whole: with what the game wrote there
        {
            string t = Abs(game, top);
            if (!Directory.Exists(t)) continue;
            foreach (string f in Directory.GetFiles(t, "*", SearchOption.AllDirectories))
            {
                string rel = f.Substring(game.Length).TrimStart('\\').Replace('\\', '/');
                if (mine.Contains(rel)) continue;
                bool foreign = Foreign(rel, keep, runtime);
                if (!foreign && !checkCreated) try { File.Delete(f); } catch { failed = true; }   // checkCreated: the game's own, put there since (DEF-140)
            }
            foreach (string d in Directory.GetDirectories(t, "*", SearchOption.AllDirectories)) dirs.Add(d.Substring(game.Length).TrimStart('\\').Replace('\\', '/'));
            dirs.Add(top);
        }
        foreach (string rel in created)
        {
            string p = Abs(game, rel);
            object h;
            try
            {
                if (!File.Exists(p)) continue;                  // never made (a run cut off before it), or gone — its folder may not exist
                if (!loose && ours.TryGetValue(rel, out h) && Sha1(p) != Convert.ToString(h)) { changed.Add(rel); leftCreated.Add(rel); continue; }   // the game's own now
                File.Delete(p);
            }
            catch { failed = true; leftCreated.Add(rel); }
        }
        foreach (string rel in replaced)
        {
            string bak = Abs(Path.Combine(game, RecordDir, "backup"), rel), cur = Abs(game, rel);
            object h; string hash = ours.TryGetValue(rel, out h) ? Convert.ToString(h) : null;
            try
            {
                if (!File.Exists(bak)) continue;
                if (!loose && hash != null && !File.Exists(cur)) { changed.Add(rel); leftReplaced.Add(rel); continue; }   // the update deleted it: the old one stays out (DEF-140)
                if (!loose && hash != null && Sha1(cur) != hash) { changed.Add(rel); leftReplaced.Add(rel); continue; }   // changed since: the update's file stays
                Writable(cur);
                File.Copy(bak, cur, true);
            }
            catch { failed = true; leftReplaced.Add(rel); }
        }
        dirs.Sort(delegate(string a, string b) { return b.Length.CompareTo(a.Length); });
        foreach (string d in dirs) try { Directory.Delete(Abs(game, d)); } catch { }   // only when empty
        // a removal that couldn't finish keeps the record, cut down to what is left, and the backups: removing again
        // finishes it (DEF-39; record.mjs does the same)
        if (failed && !rollback) { KeepLeft(game, record, leftCreated, leftReplaced, patches, leftPatches); throw Unfinished(); }
        if (failed) return changed;                             // a rollback that couldn't finish: its `partial` record stays for the next run
        try { DeleteTree(Path.Combine(game, RecordDir)); } catch { }
        return changed;
    }

    static IOException Unfinished()
    {
        return new IOException("Частину файлів перекладу не вдалося прибрати. Закрийте гру й видаліть переклад ще раз — запис про встановлення збережено.");
    }

    /** A removal that couldn't finish: its record cut down to what is left — the files it couldn't take out or put back,
     *  the patches it didn't put back — and to what the game changed since, so the retry names that again (this run's
     *  exception doesn't). The backups stay. With the whole record kept, a retry found the originals and the .pck already
     *  back and called them "changed by the game" (record.mjs `undo` cuts its record too). */
    static void KeepLeft(string game, Dictionary<string, object> record, List<string> created, List<string> replaced, List<object> patches, bool[] left)
    {
        if (record == null) return;
        var rest = new Dictionary<string, object>(record);
        var ours = new Dictionary<string, object>();
        foreach (var kv in Obj(record, "ours") ?? new Dictionary<string, object>()) if (created.Contains(kv.Key) || replaced.Contains(kv.Key)) ours[kv.Key] = kv.Value;
        var kept = new List<object>();
        for (int i = 0; i < patches.Count; i++) if (left[i]) kept.Add(patches[i]);
        rest["created"] = created; rest["replaced"] = replaced; rest["ours"] = ours; rest["patches"] = kept;
        rest["owned"] = Existing(game, Arr(record, "owned")); rest["dirs"] = Existing(game, Arr(record, "dirs"));
        try { SaveRecord(game, rest); } catch { }               // the old record stays: a retry still finishes (its words may be off)
    }
    static List<string> Existing(string game, List<object> dirs)
    {
        var l = new List<string>();
        foreach (object x in dirs) { string d = Convert.ToString(x); if (Directory.Exists(Abs(game, d))) l.Add(d); }
        return l;
    }

    /** The files a removal would delete or write that can't be opened for writing now (record.mjs filesInUse). */
    /** Another mod's file inside our folder (a `keepIfForeign` prefix) — not BepInEx's / our mods' own runtime output. */
    static bool Foreign(string rel, List<string> keep, List<string> runtime)
    {
        foreach (string r in runtime) if (string.Equals(rel, r, StringComparison.OrdinalIgnoreCase)) return false;
        foreach (string k in keep) if (rel.StartsWith(k, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }
    static List<string> InUse(string game, HashSet<string> mine, List<string> replaced, List<string> owned, List<string> keep, List<object> patches, List<string> runtime)
    {
        var check = new List<string>();
        foreach (object po in patches) { var u = po as Dictionary<string, object>; if (u != null) check.Add(Str(u, "pck")); }
        foreach (string top in owned)
        {
            string t = Abs(game, top);
            if (!Directory.Exists(t)) continue;
            foreach (string f in Directory.GetFiles(t, "*", SearchOption.AllDirectories))
            {
                string rel = f.Substring(game.Length).TrimStart('\\').Replace('\\', '/');
                if (!Foreign(rel, keep, runtime) && !mine.Contains(rel)) check.Add(rel);
            }
        }
        check.AddRange(mine); check.AddRange(replaced);
        var busy = new List<string>();
        foreach (string rel in check)
        {
            string p = Abs(game, rel);
            if (!File.Exists(p) || busy.Contains(rel)) continue;
            try { using (new FileStream(p, FileMode.Open, FileAccess.ReadWrite, FileShare.Read)) { } }
            catch (IOException) { busy.Add(rel); }
            catch (UnauthorizedAccessException) { busy.Add(rel); }
        }
        return busy;
    }
}

// ── a Godot .pck directory (the same parsing as src/godot/pck.mjs) ──
class Pck
{
    public class Entry { public string RawPath; public long Offset, RelOffset, Size, DirPos; public byte[] Md5; }
    public int Version; public long FileBase; public List<Entry> Entries = new List<Entry>();

    Dictionary<string, Entry> byPath;                    // a game's .pck can hold 200 000 entries (Until Then: 211 483)
    public Entry Find(string rawPath)
    {
        if (byPath == null) { byPath = new Dictionary<string, Entry>(StringComparer.Ordinal); foreach (Entry x in Entries) if (!byPath.ContainsKey(x.RawPath)) byPath[x.RawPath] = x; }
        Entry e; return byPath.TryGetValue(rawPath, out e) ? e : null;
    }

    public static byte[] ReadEntry(string file, Entry e)
    {
        using (var fs = File.OpenRead(file)) { var b = new byte[e.Size]; fs.Seek(e.Offset, SeekOrigin.Begin); ReadFull(fs, b); return b; }
    }
    static void ReadFull(Stream s, byte[] b) { int off = 0, r; while (off < b.Length && (r = s.Read(b, off, b.Length - off)) > 0) off += r; }

    public static Pck Read(string file)
    {
        try
        {
            using (var fs = File.OpenRead(file))
            {
                long size = fs.Length;
                var h = new byte[96]; ReadFull(fs, h);
                if (BitConverter.ToUInt32(h, 0) != 0x43504447) return null;          // 'GDPC'
                var p = new Pck { Version = (int)BitConverter.ToUInt32(h, 4) };
                long dirStart; uint flags = 0;
                if (p.Version >= 2)
                {
                    flags = BitConverter.ToUInt32(h, 20); p.FileBase = BitConverter.ToInt64(h, 24);
                    long dirOffset = p.Version >= 3 ? BitConverter.ToInt64(h, 32) : 0;
                    dirStart = p.Version >= 3 && dirOffset > 0 && dirOffset < size ? dirOffset : 96;
                }
                else dirStart = 84;
                if ((flags & 1) != 0) return null;                                   // encrypted directory
                var br = new BinaryReader(fs);
                fs.Seek(dirStart, SeekOrigin.Begin);
                uint count = br.ReadUInt32();
                if (count > 2000000) return null;
                for (uint i = 0; i < count; i++)
                {
                    int len = (int)br.ReadUInt32();
                    if (len <= 0 || fs.Position + len > size) break;
                    string raw = Encoding.UTF8.GetString(br.ReadBytes(len)).TrimEnd('\0');
                    var e = new Entry { RawPath = raw, DirPos = fs.Position };
                    e.RelOffset = br.ReadInt64(); e.Size = br.ReadInt64(); e.Md5 = br.ReadBytes(16);
                    if (p.Version >= 2) br.ReadUInt32();
                    e.Offset = p.Version >= 2 ? p.FileBase + e.RelOffset : e.RelOffset;
                    p.Entries.Add(e);
                }
                return p;
            }
        }
        catch { return null; }
    }
}

// ── the window ──
class SetupForm : Form
{
    public int ExitCode = 2;
    bool running;
    readonly TextBox folder = new TextBox();
    readonly Label status = new Label(), warn = new Label();
    readonly DarkButton install = new DarkButton { Main = true }, remove = new DarkButton(), change = new DarkButton(), close = new DarkButton();
    // everything sits on `root`, 1 px inside the form: the form's own colour around it is the window's frame
    readonly Panel root = new Panel();

    // the dark panel (the author's pick, 2026-12-12: the game's art on top, the text below on one dark colour — readable
    // whatever the picture, light or dark)
    internal static readonly Color Back = Color.FromArgb(24, 26, 31), Fore = Color.FromArgb(234, 236, 240), Dim = Color.FromArgb(160, 166, 176),
        Orange = Color.FromArgb(245, 166, 35), Red = Color.FromArgb(255, 138, 128), Field = Color.FromArgb(35, 38, 45),
        ButtonBack = Color.FromArgb(43, 47, 54), ButtonHover = Color.FromArgb(55, 60, 69), Border = Color.FromArgb(75, 82, 93),
        Accent = Color.FromArgb(45, 108, 223), AccentHover = Color.FromArgb(62, 124, 238), AccentDown = Color.FromArgb(36, 92, 196),
        ButtonDown = Color.FromArgb(34, 37, 43), BorderHover = Color.FromArgb(105, 113, 126),
        // a button that can't be pressed now: dimmer, its text still readable (the author: grey on near-black was unreadable)
        OffBack = Color.FromArgb(32, 35, 41), OffBorder = Color.FromArgb(52, 57, 65), OffText = Color.FromArgb(138, 144, 154),
        Bar = Color.FromArgb(16, 17, 21), CloseRed = Color.FromArgb(196, 43, 28);
    internal const int BarHeight = 32;

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    public SetupForm(string dir, bool uninstall)
    {
        var g = Setup.Game; var tr = Setup.Tr;
        string name = Setup.Str(g, "name");
        Text = name + " — українська локалізація";
        Font = SystemFonts.MessageBoxFont;
        AutoScaleMode = AutoScaleMode.Dpi;
        // our own frame (the author, 2026-12-12: the system's light frame and title bar spoiled the dark window): no
        // system border, a 1 px frame of the form's colour around `root`, our title bar with ✕ — the same on every
        // Windows, and in /render's picture
        FormBorderStyle = FormBorderStyle.None; MaximizeBox = false; MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Border; ForeColor = Fore;
        root.BackColor = Back; root.ForeColor = Fore;
        Controls.Add(root);
        var bar = new TitleBar { Text = Text, Bounds = new Rectangle(0, 0, 560, BarHeight), BackColor = Bar, ForeColor = Dim };
        bar.CloseClicked += delegate { Close(); };
        Drag(bar);
        root.Controls.Add(bar);

        // the banner: the game's wide picture and logo from the player's own Steam; none found → no banner
        Image hero = Setup.SteamArt("library_hero.jpg"), logo = hero == null ? null : Setup.SteamArt("logo.png");
        int top = BarHeight;
        if (hero != null) { var banner = new Banner(hero, logo) { Bounds = new Rectangle(0, BarHeight, 560, 180), BackColor = Back }; Drag(banner); root.Controls.Add(banner); top += 180; }
        // the logo names the game: the title says only what this is; else the game's name too — on its own line when the
        // two don't fit one (the whole title at 13 pt was cut off past the window's edge; GDI's word wrap broke a word)
        string titleText = logo != null ? "Українська локалізація" : name + " — українська локалізація";
        var bold = new Font(Font.FontFamily, 13f, FontStyle.Bold);
        if (logo == null && TextRenderer.MeasureText(titleText, bold).Width > 520) titleText = name + "\nУкраїнська локалізація";
        Font titleFont = FitFont(titleText, bold, 520);
        int titleH = TextRenderer.MeasureText(titleText, titleFont, new Size(520, 0), TextFormatFlags.WordBreak).Height + 2;   // a name too long even at 9 pt wraps
        int y = top + 14, dy = y + titleH + 2 - 48;            // dy: what follows moves down with the banner and the title
        root.Bounds = new Rectangle(1, 1, 560, 318 + dy);
        ClientSize = new Size(562, 320 + dy);

        var title = new Label { Text = titleText, Font = titleFont, AutoSize = false, Bounds = new Rectangle(20, y, 520, titleH) };
        string authors = Setup.Str(tr, "authors");
        var info = new Label { Text = "Версія " + (Setup.Str(tr, "version") ?? "?") + (string.IsNullOrEmpty(authors) ? "" : " · " + authors), ForeColor = Dim, AutoSize = false, Bounds = new Rectangle(20, 48 + dy, 520, 20) };
        string mt = Setup.Str(tr, "machine");
        var label = new Label { Text = mt == "unedited" ? "Машинний переклад (не вичитаний)." : mt == "edited" ? "Машинний переклад, вичитаний людиною." : "", ForeColor = Orange, AutoSize = false, Bounds = new Rectangle(20, 70 + dy, 520, 20) };
        var fl = new Label { Text = "Тека гри:", ForeColor = Dim, AutoSize = false, Bounds = new Rectangle(20, 104 + dy, 520, 18) };
        folder.Bounds = new Rectangle(20, 125 + dy, 410, 24); folder.ReadOnly = true;
        folder.BackColor = Field; folder.ForeColor = Fore; folder.BorderStyle = BorderStyle.FixedSingle;
        change.Text = "Змінити…"; change.Bounds = new Rectangle(438, 122 + dy, 102, 28);
        status.AutoSize = false; status.Bounds = new Rectangle(20, 156 + dy, 520, 40);
        // 4 lines: the build warning and, after an install, a part left out (Install's notes) — each up to two lines
        warn.AutoSize = false; warn.Bounds = new Rectangle(20, 196 + dy, 520, 66); warn.ForeColor = Red;
        install.Bounds = new Rectangle(20, 268 + dy, 150, 32); remove.Bounds = new Rectangle(178, 268 + dy, 150, 32); close.Bounds = new Rectangle(440, 268 + dy, 100, 32);
        remove.Text = "Прибрати"; close.Text = "Закрити";
        root.Controls.AddRange(new Control[] { title, info, label, fl, folder, change, status, warn, install, remove, close });

        change.Click += delegate { Pick(); };
        close.Click += delegate { Close(); };
        // closed mid-run, the game would be left half changed: the window waits (the record would still let the next run
        // take it out — DEF-42 — but the player shouldn't need to)
        FormClosing += delegate(object s, FormClosingEventArgs e)
        {
            if (!running || e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            MessageBox.Show(this, "Зачекайте, доки закінчиться: перерване встановлення лишає гру зміненою наполовину.", Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
        };
        install.Click += delegate { Run(false); };
        remove.Click += delegate { Run(true); };
        AcceptButton = install; CancelButton = close;

        string found = dir ?? Setup.FindGame();
        if (found == null && Setup.Checks(AppDomain.CurrentDomain.BaseDirectory)) found = AppDomain.CurrentDomain.BaseDirectory;
        SetFolder(found);
        if (uninstall) Shown += delegate { if (remove.Enabled) Run(true); };
    }

    /** The largest size up to the font's own (≥ 9 pt) at which every line of `text` fits `width`. */
    static Font FitFont(string text, Font f, int width)
    {
        for (float size = f.Size; size > 9f; size -= 0.5f)
        {
            var ff = size == f.Size ? f : new Font(f.FontFamily, size, f.Style);
            if (TextRenderer.MeasureText(text, ff).Width <= width) return ff;
            if (ff != f) ff.Dispose();
        }
        return new Font(f.FontFamily, 9f, f.Style);
    }

    /** Pressing on `c` moves the window, as the system's title bar does. */
    void Drag(Control c)
    {
        c.MouseDown += delegate(object s, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left || (c is TitleBar && ((TitleBar)c).OverClose(e.Location))) return;
            ReleaseCapture(); SendMessage(Handle, 0xA1, (IntPtr)2, IntPtr.Zero);     // WM_NCLBUTTONDOWN, HTCAPTION
        };
    }

    // a window without the system's border: its shadow (CS_DROPSHADOW) and, on Windows 11, round corners with a frame of
    // our colour (DWMWA_WINDOW_CORNER_PREFERENCE = 33 → round, DWMWA_BORDER_COLOR = 34); older Windows: square, our 1 px
    protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ClassStyle |= 0x20000; return p; } }
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try { int round = 2, colour = Border.R | (Border.G << 8) | (Border.B << 16); DwmSetWindowAttribute(Handle, 33, ref round, 4); DwmSetWindowAttribute(Handle, 34, ref colour, 4); } catch { }
    }

    void SetFolder(string dir)
    {
        folder.Text = dir ?? "";
        warn.Text = "";
        bool ok = Setup.Checks(dir);
        var rec = ok ? Setup.ReadRecord(dir) : null;
        install.Enabled = ok; remove.Enabled = rec != null;
        bool partial = Setup.IsPartial(rec);
        install.Text = rec != null && !partial ? "Оновити" : "Встановити";
        if (dir == null) status.Text = "Гру не знайдено в Steam. Натисніть «Змінити…» і вкажіть теку гри.";
        else if (!ok) status.Text = "У цій теці немає файлів гри «" + Setup.Str(Setup.Game, "name") + "». Вкажіть іншу.";
        else if (partial) status.Text = "Минуле встановлення не завершилося. Натисніть «Встановити» ще раз або «Прибрати».";
        else if (rec != null) status.Text = "Переклад уже встановлено (версія " + (Setup.Str(Setup.Obj(rec, "meta"), "version") ?? "?") + ").";
        else status.Text = "Гру знайдено. Натисніть «Встановити».";
        string bw = ok ? Setup.BuildWarning(dir) : null;   // any folder: found in Steam, chosen with «Змінити…», or /DIR=
        if (bw != null) warn.Text = bw;
        if (ok && Setup.LbkInstalled(dir)) { warn.Text = "Цю гру вже перекладено через LBK Launcher — спершу приберіть той переклад у LBK."; install.Enabled = false; }
        ActiveControl = install.Enabled ? install : remove.Enabled ? remove : change;   // not the path box (it'd be selected)
    }

    void Pick()
    {
        string picked = FolderPicker.Show(Handle, "Тека гри «" + Setup.Str(Setup.Game, "name") + "»");
        if (picked == null) return;
        SetFolder(picked);
    }

    void Run(bool uninstall)
    {
        string game = folder.Text;
        foreach (Control c in root.Controls) if (c is Button) c.Enabled = false;
        running = true;
        status.Text = uninstall ? "Прибираю переклад…" : "Встановлюю…";
        var t = new Thread(delegate()
        {
            string error = null;
            List<string> notes = null;
            try
            {
                if (uninstall) { string note = Setup.ChangedNote(Setup.Undo(game)); if (note != null) notes = new List<string> { note }; }
                else notes = Setup.Install(game, delegate(string s) { BeginInvoke((Action)delegate { status.Text = s; }); });
            }
            catch (UnauthorizedAccessException) { error = "Немає прав на запис у теку гри. Запустіть програму від імені адміністратора (права кнопка → «Запуск від імені адміністратора»)."; }
            catch (IOException e) { error = "Файл гри зайнятий — закрийте гру й спробуйте ще раз.\n\n" + e.Message; }
            catch (Exception e) { error = e.Message; }
            BeginInvoke((Action)delegate
            {
                running = false;
                foreach (Control c in root.Controls) if (c is Button) c.Enabled = true;
                SetFolder(game);
                if (error != null) { MessageBox.Show(this, error, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); ExitCode = 1; return; }
                ExitCode = 0;
                // what a removal left (the game changed it since) is said, not "as they were" (DEF-44)
                status.Text = uninstall ? (notes != null ? "Переклад прибрано." : "Переклад прибрано — файли гри як були.") : "Готово! Запускайте гру.";
                // a part left out (the separate locale in a player's BepInEx it can't load in): why, under «Готово!»; what a
                // removal left: under «Переклад прибрано.»
                if (notes != null && notes.Count > 0) warn.Text = (warn.Text.Length > 0 ? warn.Text + "\n" : "") + string.Join("\n", notes);
            });
        });
        t.IsBackground = true; t.Start();
    }
}

// A button of the dark window, drawn by us in every state (the system's flat button drew a disabled one's text grey on
// near-black — the author: unreadable): the main one blue while it can be pressed; a disabled one dimmer, still readable.
class DarkButton : Button
{
    public bool Main;
    bool hover, down;
    public DarkButton()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        FlatStyle = FlatStyle.Flat; Cursor = Cursors.Hand;
    }
    protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hover = false; down = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { down = true; Invalidate(); } base.OnMouseDown(e); }
    protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
    protected override void OnEnabledChanged(EventArgs e) { Cursor = Enabled ? Cursors.Hand : Cursors.Default; Invalidate(); base.OnEnabledChanged(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics; Rectangle r = ClientRectangle;
        Color back, border, text;
        if (!Enabled) { back = SetupForm.OffBack; border = SetupForm.OffBorder; text = SetupForm.OffText; }
        else if (Main) { back = down ? SetupForm.AccentDown : hover ? SetupForm.AccentHover : SetupForm.Accent; border = back; text = Color.White; }
        else { back = down ? SetupForm.ButtonDown : hover ? SetupForm.ButtonHover : SetupForm.ButtonBack; border = hover ? SetupForm.BorderHover : SetupForm.Border; text = SetupForm.Fore; }
        using (var b = new SolidBrush(Parent != null ? Parent.BackColor : SetupForm.Back)) g.FillRectangle(b, r);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (GraphicsPath path = Round(new RectangleF(0.5f, 0.5f, r.Width - 1.5f, r.Height - 1.5f), 4f))
        {
            using (var b = new SolidBrush(back)) g.FillPath(b, path);
            using (var p = new Pen(border)) g.DrawPath(p, path);
        }
        g.SmoothingMode = SmoothingMode.None;
        if (Focused && ShowFocusCues && Enabled)
            using (var p = new Pen(Color.FromArgb(170, 255, 255, 255)) { DashStyle = DashStyle.Dot }) g.DrawRectangle(p, 4, 4, r.Width - 9, r.Height - 9);
        TextRenderer.DrawText(g, Text, Font, r, text, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis);
    }
    internal static GraphicsPath Round(RectangleF r, float rad)
    {
        var p = new GraphicsPath(); float d = rad * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure(); return p;
    }
}

// Our title bar (the window has no system border): its text on the left, ✕ on the right (red under the mouse, as
// Windows' own); pressing anywhere else moves the window (SetupForm.Drag).
class TitleBar : Control
{
    public event EventHandler CloseClicked;
    bool overClose;
    public TitleBar() { SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true); }
    Rectangle CloseBox { get { return new Rectangle(ClientSize.Width - 46, 0, 46, ClientSize.Height); } }
    internal bool OverClose(Point p) { return CloseBox.Contains(p); }
    protected override void OnMouseMove(MouseEventArgs e) { bool o = OverClose(e.Location); if (o != overClose) { overClose = o; Invalidate(); } base.OnMouseMove(e); }
    protected override void OnMouseLeave(EventArgs e) { if (overClose) { overClose = false; Invalidate(); } base.OnMouseLeave(e); }
    protected override void OnMouseClick(MouseEventArgs e) { if (e.Button == MouseButtons.Left && OverClose(e.Location) && CloseClicked != null) CloseClicked(this, EventArgs.Empty); base.OnMouseClick(e); }
    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics; Rectangle box = CloseBox;
        using (var b = new SolidBrush(BackColor)) g.FillRectangle(b, ClientRectangle);
        TextRenderer.DrawText(g, Text, Font, new Rectangle(12, 0, box.X - 16, ClientSize.Height), ForeColor,
            TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        if (overClose) using (var b = new SolidBrush(SetupForm.CloseRed)) g.FillRectangle(b, box);
        int cx = box.X + box.Width / 2, cy = box.Height / 2, k = 5;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var p = new Pen(overClose ? Color.White : SetupForm.Fore, 1.2f)) { g.DrawLine(p, cx - k, cy - k, cx + k, cy + k); g.DrawLine(p, cx - k, cy + k, cx + k, cy - k); }
    }
}

// The game's art on top of the window (the author's pick, 2026-12-12): Steam's wide picture cropped to fill, fading into
// the dark panel below; its logo bottom-left (Steam's own default place for it), a little shade behind it. No text is
// drawn over the picture.
class Banner : Control
{
    readonly Image hero, logo;
    public Banner(Image hero, Image logo)
    {
        this.hero = hero; this.logo = logo;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics; int w = ClientSize.Width, h = ClientSize.Height;
        if (w <= 0 || h <= 0) return;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.SmoothingMode = SmoothingMode.HighQuality;
        float s = Math.Max((float)w / hero.Width, (float)h / hero.Height), dw = hero.Width * s, dh = hero.Height * s;
        g.DrawImage(hero, new RectangleF((w - dw) / 2f, (h - dh) / 2f, dw, dh));
        if (logo != null)
        {
            int sw = w * 6 / 10;
            using (var b = new LinearGradientBrush(new Rectangle(-1, 0, sw + 2, h), Color.FromArgb(120, 0, 0, 0), Color.FromArgb(0, 0, 0, 0), 0f)) g.FillRectangle(b, 0, 0, sw, h);
        }
        int fy = h * 55 / 100;                               // the picture fades into the panel below
        using (var b = new LinearGradientBrush(new Rectangle(0, fy - 1, w, h - fy + 2), Color.FromArgb(0, BackColor), BackColor, 90f)) g.FillRectangle(b, 0, fy, w, h - fy);
        if (logo != null)
        {
            float ls = Math.Min(w * 0.42f / logo.Width, h * 0.62f / logo.Height), lw = logo.Width * ls, lh = logo.Height * ls, m = h * 0.09f;
            g.DrawImage(logo, new RectangleF(m * 1.5f, h - lh - m, lw, lh));
        }
    }
}

// The modern "Select folder" dialog (IFileOpenDialog + FOS_PICKFOLDERS), as in tools/pickfolder.cs.
static class FolderPicker
{
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogCoClass { }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler();
        void GetParent();
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes();
        void Compare();
    }

    [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileOpenDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
        void SetOptions(uint fos); void GetOptions(out uint fos);
        void SetDefaultFolder(); void SetFolder(); void GetFolder(); void GetCurrentSelection(); void SetFileName(); void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel(); void SetFileNameLabel();
        void GetResult(out IShellItem item);
    }

    const uint FOS_PICKFOLDERS = 0x20, FOS_FORCEFILESYSTEM = 0x40, SIGDN_FILESYSPATH = 0x80058000;

    public static string Show(IntPtr owner, string title)
    {
        try
        {
            var dlg = (IFileOpenDialog)new FileOpenDialogCoClass();
            uint opts; dlg.GetOptions(out opts);
            dlg.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
            dlg.SetTitle(title);
            if (dlg.Show(owner) != 0) return null;
            IShellItem item; dlg.GetResult(out item);
            string path; item.GetDisplayName(SIGDN_FILESYSPATH, out path);
            return path;
        }
        catch
        {
            using (var fb = new FolderBrowserDialog { Description = title }) return fb.ShowDialog() == DialogResult.OK ? fb.SelectedPath : null;
        }
    }
}
