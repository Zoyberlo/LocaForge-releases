// LocaForge.Locale for Unity IL2CPP games - a BepInEx 6 plugin (roadmap U3, IL2CPP): the game's own language menu
// gets a separate Ukrainian ("uk") next to its other languages, while English stays English. The twin of the Mono
// plugin (../LocaForgeLocale.cs, BepInEx 5, compiled on the user's PC against the game's Managed DLLs): an IL2CPP game
// has no Managed DLLs to compile against, so this one is built ONCE, with LocaForge (scripts/localeplugin.mjs,
// scripts/build.ps1), against BepInEx 6's own core DLLs only, and reaches everything of the game - Unity, its
// localization system, XUnity - by reflection over the interop assemblies BepInEx generates on the game's first start
// (BepInEx/interop). Nothing of the game is in this source or in the DLL.
//
// Copyright (C) 2026 the LocaForge authors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The Mono plugin's core (step 1) - the data file (locale.tsv: LocaleData, State, StartRule, XUnityOverlay and Adapter
// below are the Mono plugin's, character for character - a test holds them so), the player's choice (state.txt), the
// game's own restore of its saved language answered (the restore window, and the start rule once per start), the settings
// (BepInEx/config/locaforge.locale.cfg, the same file: the plugin id is the same), the hotkey (left Alt+L), XUnity.
// AutoTranslator's overlay on only while Ukrainian is selected, never Russian, a hidden driver object of its own, no
// switch while a scene is loading or just after one, the keys read from either input system, a watchdog thread that
// says when frames stop - and the localization systems: which of Unity Localization, I2 and Dialogue System the game
// has is found and logged; Unity Localization has its adapter (step 2, UlAdapter - the recon's rules are next to
// Systems.Make), I2 and Dialogue System none yet.
// Everything it does is logged to BepInEx/LogOutput.log as "LocaForge.Locale: ...".
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Linq.Expressions;
using System.Reflection;
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text;
using System.Threading;
using BepInEx;
using BepInEx.Configuration;
using BepInEx.Logging;
using BepInEx.Unity.IL2CPP;
using HarmonyLib;
using Il2CppInterop.Common.XrefScans;
using Il2CppInterop.Runtime;
using Il2CppInterop.Runtime.Injection;
using Il2CppInterop.Runtime.InteropTypes;
using Il2CppInterop.Runtime.InteropTypes.Arrays;
using System.Runtime.InteropServices;

namespace LocaForge.LocalePlugin.Il2Cpp
{
    [BepInPlugin(Plugin.Id, "LocaForge Ukrainian locale", Plugin.Version)]
    [BepInDependency("gravydevsupreme.xunity.autotranslator", BepInDependency.DependencyFlags.SoftDependency)]
    public class Plugin : BasePlugin
    {
        public const string Id = "locaforge.locale";          // the Mono plugin's id: the same BepInEx/config/locaforge.locale.cfg
        public const string Version = "1.0.0";
        public const string DataFile = "locale.tsv";
        public const string StateFile = "state.txt";
        public const string FormsFile = "forms.tsv";          // the game fonts' Ukrainian letter forms (DEF-269): GlyphForms
        public const string DefaultHotkey = "L + LeftAlt";
        const float InputGrace = 3f;           // a language change this soon after a key press or a click is the player's

        internal static new ManualLogSource Log;   // BepInEx's logger for this plugin, static: the shared classes say Plugin.Log
        internal static Plugin Instance;           // the driver's way in: a plain C# reference (Driver.Tick, ReferenceEquals)
        static readonly Stopwatch Clock = Stopwatch.StartNew();
        internal static float Now { get { return (float)Clock.Elapsed.TotalSeconds; } }

        internal LocaleData Data;
        internal string Uk;                     // the target code, "uk"
        State state;
        readonly List<Adapter> adapters = new List<Adapter>();
        Adapter primary;                        // the system whose language list is the game's menu
        Hotkey hotkey;
        ConfigEntry<float> restoreWindow;
        ConfigEntry<bool> driveXUnity;
        float windowUntil, lastInput = -100f;
        StartRule startRule;                    // the game's re-apply of its saved language after the window, once a start
        GlyphForms forms;                       // the game fonts' Ukrainian letter forms, while Ukrainian is selected (DEF-269)
        string lastKind;                        // the last input's kind ("a key", "a click", "a gamepad button") - for the log
        string expected;                        // a language we selected ourselves: its change is not the player's choice
        string why;                             // why Ukrainian is being selected (the log line)
        bool wantUk, off, idle, xunitySeen;
        int xunityWant = -1;                    // XUnity's overlay: 1 on, 0 off, -1 nothing to do

        internal bool Off { get { return off; } }

        public override void Load()
        {
            Log = base.Log;
            Instance = this;
            FieldValueHook.Check();
            // the LEFT Alt: on Windows AltGr (the right Alt) is Ctrl+Alt - and Luma Island's Ctrl+L is its bug reporter.
            // Written as BepInEx 5's KeyboardShortcut writes it (the Mono plugin's setting): BepInEx 6 for IL2CPP has none.
            ConfigEntry<string> keys = Config.Bind("General", "Hotkey", DefaultHotkey,
                "Switches the game between Ukrainian and the language chosen before it (English when that was Russian). The left Alt: AltGr is Ctrl+Alt on Windows");
            restoreWindow = Config.Bind("General", "RestoreWindowSeconds", 15f,
                "For this many seconds after the start and after each scene load, a language change that no key press or click came before is the game restoring its saved language: Ukrainian is put back when it was the last choice");
            driveXUnity = Config.Bind("General", "DriveXUnity", true,
                "XUnity.AutoTranslator's text overlay is on only while Ukrainian is selected, so English stays English");
            hotkey = Hotkey.Parse(keys.Value);
            if (hotkey == null)
            {
                Log.LogWarning("LocaForge.Locale: the hotkey '" + keys.Value + "' can't be read - " + DefaultHotkey + " instead");
                hotkey = Hotkey.Parse(DefaultHotkey);
            }
            string dir = PluginDir();
            string error;
            Data = LocaleData.Read(Path.Combine(dir, DataFile), out error);
            if (Data == null) { Log.LogError("LocaForge.Locale: " + error + " - the plugin stays off"); off = true; return; }
            Uk = Data.Target;
            state = State.Read(Path.Combine(dir, StateFile));
            forms = GlyphForms.Read(Path.Combine(dir, FormsFile));
            foreach (Systems.Found f in Systems.Detect(Path.Combine(Paths.BepInExRootPath, "interop")))
            {
                Adapter a = Systems.Make(f, this);
                if (a != null) adapters.Add(a);
                Log.LogInfo("LocaForge.Locale: " + f.Label + " found (" + f.Type + " in " + Path.GetFileName(f.File) + ", " + LinesOf(f.Id)
                    + " of our lines for it) - " + (a != null ? "its adapter is in" : "adapter not built yet"));
            }
            foreach (Adapter a in adapters)
            {
                try { a.Early(); }
                catch (Exception e) { Log.LogWarning("LocaForge.Locale: " + a.Name + ": " + e.Message); }
            }
            windowUntil = Now + restoreWindow.Value;
            startRule = new StartRule(Now);
            Log.LogInfo("LocaForge.Locale " + Version + " (IL2CPP): " + Data.Count + " lines (" + Data.Summary() + "), source '" + Data.Source
                + "', last choice '" + (state.Last ?? "none: the first start") + "', hotkey " + hotkey);
            if (adapters.Count == 0)
            {
                idle = true;                    // step 1: the files, the keys and the scenes are read; nothing is switched
                Log.LogInfo("LocaForge.Locale: no adapter for this game's localization system in this build - nothing is registered or switched, XUnity's overlay is left as it is");
            }
            // the per-frame work runs on an object of our own, hidden and kept across scenes: a game may destroy the
            // BepInEx manager's object with every component on it (Luma Island does - seen in its log, Mono)
            if (!Driver.Start()) { Log.LogError("LocaForge.Locale: no per-frame driver could be made - the plugin stays off"); off = true; return; }
            FieldValueHook.Check();             // no hooks yet at the start of Load: the driver's own type made the library set them
            lastLoadAt = Now;                   // the game's first scenes come right after: the first switch settles too
            if (!idle) watchdog = new Timer(Watch, null, 2000, 2000);
        }

        // -- the watchdog: a thread of its own says when frames stop (Windblown hung on a scene change after the recon's
        // switch, 2026-12-03 - the log then said nothing). Managed state only: no Unity or interop call off the main thread.
        Timer watchdog;
        volatile int frames;
        internal volatile string doing = "starting";   // what the plugin did last on the main thread (the adapters say too)
        int framesSeen = -1;
        float stillSince = -1f;
        bool stallSaid;

        void Watch(object _)
        {
            try
            {
                int f = frames;
                float now = Now;
                if (f != framesSeen) { if (stallSaid) Log.LogInfo("LocaForge.Locale: frames again after " + (now - stillSince).ToString("0", CultureInfo.InvariantCulture) + " s"); framesSeen = f; stillSince = now; stallSaid = false; return; }
                if (!stallSaid && now - stillSince >= 10f)
                {
                    stallSaid = true;
                    Log.LogWarning("LocaForge.Locale: no frame for " + (now - stillSince).ToString("0", CultureInfo.InvariantCulture) + " s (the game is paused or in the background - or it hangs); the plugin's last step: " + doing);
                }
            }
            catch (Exception) { }
        }

        /// <summary>The plugin's folder: where its DLL was loaded from (BepInEx/plugins/LocaForge.Locale).</summary>
        static string PluginDir()
        {
            string at = null;
            try { at = typeof(Plugin).Assembly.Location; } catch (Exception) { }
            return !string.IsNullOrEmpty(at) ? Path.GetDirectoryName(at) : Path.Combine(Paths.PluginPath, "LocaForge.Locale");
        }

        int LinesOf(string system)
        {
            Dictionary<string, Dictionary<string, string>> groups;
            int n = 0;
            if (Data.Systems.TryGetValue(system, out groups)) foreach (var g in groups) n += g.Value.Count;
            return n;
        }

        void OnSceneLoaded()
        {
            lastLoadAt = Now;
            doing = "a scene was loaded";
            windowUntil = Now + restoreWindow.Value;                         // a menu scene restores its saved language
            if (forms != null) forms.SceneLoaded();                          // a scene's own font assets: looked at soon
            foreach (Adapter a in adapters)                                  // a scene brings sources / tables of its own
            {
                if (a.Failed) continue;
                try { a.OnScene(); }
                catch (Exception e) { a.Failed = true; Log.LogError("LocaForge.Locale: " + a.Name + ": " + e); }
            }
        }

        /// <summary>The system whose language list is the game's menu: only its changes are the player's or the game's.</summary>
        internal Adapter Primary { get { return primary; } }

        bool ran;
        float waitSaidAt = -1f;

        /// <summary>Once a frame, from the driver.</summary>
        internal void Frame()
        {
            if (off) return;
            frames++;
            if (!ran) { ran = true; Log.LogInfo("LocaForge.Locale: running (frame " + Interop.FrameCount() + ", on " + Driver.Where + ")"); }
            try { Step(); }
            catch (Exception e) { Log.LogError("LocaForge.Locale: " + e); off = true; }
            if (!idle && primary == null && !off && Now - waitSaidAt >= 10f)                // a system that never gets
            {                                                                               // ready: said, not silent
                waitSaidAt = Now;
                foreach (Adapter a in adapters)
                {
                    if (a.Failed || a.Ready) continue;
                    string w;
                    try { w = a.Waiting; } catch (Exception e) { w = e.GetType().Name + ": " + e.Message; }
                    Log.LogInfo("LocaForge.Locale: " + a.Name + " not ready yet: " + w);
                }
            }
        }

        bool RememberedUk { get { return state.Last == null || Same(state.Last, Uk); } }   // the first start -> Ukrainian

        void Step()
        {
            if (Scenes.Poll()) OnSceneLoaded();
            if (Scenes.Loading != null) { lastLoadAt = Now; doing = "the game is loading the scene '" + Scenes.Loading + "'"; }
            NoteInput();
            if (idle)
            {
                if (hotkey.IsDown()) Log.LogInfo("LocaForge.Locale: " + hotkey + " pressed - nothing to switch: no adapter for this game's localization system yet");
                return;
            }
            bool alive = false;
            foreach (Adapter a in adapters)                       // each system: set up (Ukrainian registered), then its
            {                                                     // every-frame work (new sources, the language polled)
                if (a.Failed) continue;
                alive = true;
                try
                {
                    if (!a.Ready) a.Ready = a.Init();
                    if (a.Ready) a.Tick();
                }
                catch (Exception e) { a.Failed = true; Log.LogError("LocaForge.Locale: " + a.Name + ": " + e); }
                if (a.Failed && a == primary) { Log.LogError("LocaForge.Locale: " + a.Name + " failed - the plugin stays off"); off = true; return; }
            }
            if (primary == null)
            {
                foreach (Adapter a in adapters) if (!a.Failed && a.Ready && a.CanSelect) { primary = a; break; }
                if (primary == null) { if (!alive) { Log.LogError("LocaForge.Locale: no localization system could be set up - the plugin stays off"); off = true; } return; }
                if (RememberedUk) { wantUk = true; why = state.Last == null ? "the first start" : "the last choice"; }
            }
            if (!xunitySeen && !wantUk && expected == null)        // XUnity follows the language the game starts in
            {                                                      // (a switch of ours pending: its change event decides)
                string cur = primary.Current;
                if (cur != null) { xunitySeen = true; xunityWant = Same(cur, Uk) ? 1 : 0; }
            }
            if (wantUk)
            {
                string cur = primary.Current;
                if (cur != null && CanSwitch("selecting Ukrainian"))  // never inside the game's own scene load
                {
                    wantUk = false;
                    if (!Same(cur, Uk))
                    {
                        expected = Uk;
                        // said before the switch too: the game loads its tables inside it (a hang there shows here)
                        Log.LogInfo("LocaForge.Locale: selecting Ukrainian (" + why + "; the game's language was '" + cur + "')");
                        doing = "selecting Ukrainian (" + why + ")";
                        if (SelectSafe(Uk))
                        {
                            Log.LogInfo("LocaForge.Locale: Ukrainian selected (" + why + ")");
                            bool first = !startRule.Armed && startRule.From == null;
                            startRule.Switched(cur);                  // the first switch: the game's start language
                            if (first && startRule.Armed) Log.LogInfo("LocaForge.Locale: the start rule waits for the game's first change back to '" + cur + "' (within " + StartRule.Within + " s of the start, once; a key, click or gamepad button before it doesn't matter)");
                        }
                        else { expected = null; Log.LogWarning("LocaForge.Locale: Ukrainian could not be selected"); }
                        doing = "Ukrainian selected (" + why + ")";
                    }
                }
            }
            if (forms != null) forms.Tick(Same(primary.Current, Uk));  // the fonts' Ukrainian forms on / off with the language
            if (hotkey.IsDown()) toggleWanted = true;                // pressed while a scene loads: done once it is loaded
            if (toggleWanted && CanSwitch("the hotkey")) { toggleWanted = false; Toggle(); }
            if (xunityWant >= 0)
            {
                if (!driveXUnity.Value) xunityWant = -1;
                else if (XUnityOverlay.Set(xunityWant == 1) != 0) xunityWant = -1;   // 0 = XUnity not up yet: next frame
            }
        }

        bool toggleWanted;
        float loadSaidAt = -100f, lastLoadAt = -100f;
        const float Settle = 5f;               // seconds with no scene loading before a switch of the plugin's

        /// <summary>A language switch is made only while no scene is loading, and not within Settle seconds of one (or of
        /// the plugin's start) - said in the log (every 10 s) while it waits. A switch makes Unity Localization release the
        /// old tables and (InitializeSynchronously) wait for its initialization right there; made inside the game's own
        /// async scene load, that wait never came back: Haste hung both times (Mono, 2026-12-03); Windblown hung on a
        /// scene change after a switch (the IL2CPP recon, 2026-12-03 - its tables were empty then): a game's start goes
        /// through scenes one after another, and the switch is made once it has settled. The game's own switches come
        /// from its menu, with no scene loading.</summary>
        internal bool CanSwitch(string what)
        {
            string scene = Scenes.Loading;
            float since = Now - lastLoadAt;
            if (scene == null && since >= Settle) return true;
            if (Now - loadSaidAt >= 10f)
            {
                loadSaidAt = Now;
                Log.LogInfo("LocaForge.Locale: " + what + " waits - " + (scene != null ? "the game is loading the scene '" + scene + "'"
                    : "a scene was loaded (or the plugin started) " + since.ToString("0.0", CultureInfo.InvariantCulture) + " s ago, " + Settle + " s are waited"));
            }
            return false;
        }

        /// <summary>A key, a click or a gamepad button this frame (GameInput). Its time counts for the restore window only;
        /// its kind is for the log (StartRule.LastInput). None readable: every change in the window counts as the game's.</summary>
        void NoteInput()
        {
            string kind = GameInput.AnyPressed();
            if (kind != null) { lastInput = Now; lastKind = kind; }
        }

        /// <summary>The selected language changed (the adapter's event) - the player's choice, the game's restore, or ours.
        /// Two rules tell the game's restore of its saved language from the player's choice: the restore window (within
        /// RestoreWindowSeconds of the start or a scene load, no input just before - Luma Island's main menu) and the start
        /// rule (StartRule: the first change back to the start language within 90 s, once - Morbid Metal's re-apply ~21 s
        /// after the switch, 2026-12-03).</summary>
        internal void OnChanged(string code)
        {
            if (code == null || off) return;
            bool isUk = Same(code, Uk);
            xunitySeen = true;
            xunityWant = isUk ? 1 : 0;
            if (expected != null && Same(code, expected)) { expected = null; return; }
            expected = null;
            float now = Now;
            string input = StartRule.LastInput(lastKind, lastInput, now);   // for the log; the start rule doesn't judge it
            if (!isUk && RememberedUk && now < windowUntil && now - lastInput > InputGrace)
            {
                startRule.Answered(code);
                Log.LogInfo("LocaForge.Locale: the game set '" + code + "' (its own saved language - the restore window: within "
                    + restoreWindow.Value + " s of the start or a scene load, no key, click or gamepad button just before; " + input + ") - Ukrainian put back");
                PutBack(code, "put back after the game's restore (the restore window)");
                return;
            }
            string note = null;
            if (!isUk && startRule.Judge(code, now, RememberedUk, out note))
            {
                Log.LogInfo("LocaForge.Locale: the game set '" + code + "' again (its own saved language - " + note + "; " + input + ") - Ukrainian put back, once this start");
                PutBack(code, "put back after the game's re-apply (the start rule)");
                return;
            }
            if (isUk) state.Last = Uk; else { state.Last = code; if (!IsRussian(code)) state.Previous = code; }
            state.Save();
            Log.LogInfo("LocaForge.Locale: the player chose '" + code + "' - remembered (" + (note != null ? note + "; " : "") + input + ")");
        }

        /// <summary>The game's restore answered: Ukrainian selected again (never inside a scene load - Step's CanSwitch).</summary>
        void PutBack(string code, string reason)
        {
            if (!IsRussian(code)) { state.Previous = code; state.Save(); }   // never a way back to Russian (Back)
            wantUk = true; why = reason;
            doing = reason;
        }

        void Toggle()
        {
            if (primary == null) return;
            string cur = primary.Current;
            if (cur == null) return;
            string to;
            if (Same(cur, Uk)) to = Back();
            else { if (!IsRussian(cur)) state.Previous = cur; to = Uk; }
            if (to == null) return;
            windowUntil = 0f;                                     // the player's own pick is never "put back"
            expected = to;
            doing = "the hotkey: selecting '" + to + "'";
            if (!SelectSafe(to)) { expected = null; Log.LogWarning("LocaForge.Locale: '" + to + "' could not be selected"); return; }
            state.Last = to; state.Save();
            Log.LogInfo("LocaForge.Locale: " + hotkey + " - switched to '" + to + "'");
        }

        /// <summary>The language the hotkey goes back to from Ukrainian: the one chosen before it - never Russian
        /// (LocaForge's rule: a game whose language was Russian goes back to English, the source); null = none.</summary>
        string Back()
        {
            string p = state.Previous;
            if (!string.IsNullOrEmpty(p) && !IsRussian(p) && primary.Has(p)) return p;
            string s = primary.SourceCode;
            return s != null && !IsRussian(s) ? s : null;
        }

        /// <summary>Every language the plugin selects goes through here: Russian never (whatever state.txt or the game says).</summary>
        bool SelectSafe(string code)
        {
            if (IsRussian(code)) { Log.LogWarning("LocaForge.Locale: '" + code + "' is never selected by the plugin"); return false; }
            return primary.Select(code);
        }

        /// <summary>ru, ru-RU, ru_RU, rus, "Russian", "Russian (Russia)" (I2 / Dialogue System name their languages), the
        /// native name - src/translate/russian.mjs (DEF-50). The stem is escaped: this source stays
        /// ASCII.</summary>
        internal static bool IsRussian(string s)
        {
            string b = Base(s);
            return b == "ru" || b == "rus" || b == "russian" || b.StartsWith("\u0440\u0443\u0441\u0441\u043a", StringComparison.Ordinal);
        }

        internal static bool Same(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }

        /// <summary>A language id or name's base, lower-cased: "en-US" -> "en", "English (United States)" -> "english".</summary>
        internal static string Base(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            string b = s.Trim().ToLowerInvariant();
            int i = b.IndexOfAny(new char[] { '-', '_', ' ', '(' });
            return i > 0 ? b.Substring(0, i) : b;
        }

        /// <summary>Is this language id or name the language of `code` ("en": "en", "en-US", "English"; "uk": "uk-UA",
        /// "Ukrainian", the native name)?</summary>
        internal static bool LangIs(string s, string code)
        {
            string b = Base(s), want = Base(code);
            if (b.Length == 0 || want.Length == 0) return false;
            if (b == want) return true;
            if (want == "en") return b == "english";
            if (want == "uk") return b == "ukrainian" || b == LocaleData.Ukrainian.ToLowerInvariant();
            return false;
        }

        internal static string Join(List<string> xs, int max)
        {
            var sb = new StringBuilder();
            for (int i = 0; i < xs.Count && i < max; i++) { if (i > 0) sb.Append(", "); sb.Append(xs[i]); }
            if (xs.Count > max) sb.Append(", ... (" + xs.Count + ")");
            return sb.ToString();
        }
    }

    /// <summary>The plugin's per-frame work, on a hidden object of its own kept across scenes. An IL2CPP game's
    /// component can't be a C# class of ours compiled against Unity as in Mono: the driver is a subclass of the interop
    /// MonoBehaviour made at runtime (Reflection.Emit - which interop assemblies a game has is known only there),
    /// registered with Il2CppInterop's ClassInjector and put on a GameObject of our own (HideAndDontSave +
    /// DontDestroyOnLoad); when that can't be made, on BepInEx's own object (IL2CPPChainloader.AddUnityComponent - the
    /// way the recon's spike proved, 2026-12-03). Its Update / OnDestroy call Tick / Gone here. The plugin is looked at
    /// as a plain C# reference (ReferenceEquals): the Mono plugin's driver once asked "Host != null", Unity's == said a
    /// destroyed component was null, and it never ran (Luma Island, 2026-12-03).</summary>
    public static class Driver                // public: the emitted type calls Tick / Gone from its own (dynamic) assembly
    {
        internal static string Where = "nothing yet";
        static Type type;
        static bool onBepInEx;

        public static void Tick() { Plugin p = Plugin.Instance; if (!ReferenceEquals(p, null)) p.Frame(); }

        public static void Gone()
        {
            Plugin p = Plugin.Instance;
            if (ReferenceEquals(p, null) || p.Off) return;
            if (onBepInEx) { Plugin.Log.LogInfo("LocaForge.Locale: the driver on BepInEx's object is gone (the game quits, or destroyed it) - the plugin stops here"); return; }
            Plugin.Log.LogInfo("LocaForge.Locale: its own object is gone (the game quits, or destroyed it)");
            if (OnBepInEx()) Plugin.Log.LogInfo("LocaForge.Locale: the plugin goes on on BepInEx's object");
        }

        internal static bool Start()
        {
            try { type = Emit(); }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: the driver's type can't be made: " + Interop.Err(e)); return false; }
            try { OwnObject(); Where = "its own object"; return true; }
            catch (Exception e) { Plugin.Log.LogWarning("LocaForge.Locale: no object of its own (" + Interop.Err(e) + ") - runs on BepInEx's"); }
            return OnBepInEx();
        }

        static Type Emit()
        {
            Type mb = Interop.Type("UnityEngine.MonoBehaviour", "UnityEngine.CoreModule");
            if (mb == null) throw new TypeLoadException("UnityEngine.MonoBehaviour is not in BepInEx's interop assemblies");
            ConstructorInfo baseCtor = mb.GetConstructor(new[] { typeof(IntPtr) });
            if (baseCtor == null) throw new MissingMethodException("UnityEngine.MonoBehaviour(IntPtr)");
            AssemblyBuilder ab = AssemblyBuilder.DefineDynamicAssembly(new AssemblyName("LocaForge.Locale.Driver"), AssemblyBuilderAccess.Run);
            TypeBuilder tb = ab.DefineDynamicModule("LocaForge.Locale.Driver").DefineType("LocaForge.Locale.Driver",
                TypeAttributes.Public | TypeAttributes.Sealed | TypeAttributes.Class, mb);
            // Il2CppInterop makes a registered type's objects through its (IntPtr) constructor
            ILGenerator il = tb.DefineConstructor(MethodAttributes.Public | MethodAttributes.HideBySig, CallingConventions.Standard,
                new[] { typeof(IntPtr) }).GetILGenerator();
            il.Emit(OpCodes.Ldarg_0); il.Emit(OpCodes.Ldarg_1); il.Emit(OpCodes.Call, baseCtor); il.Emit(OpCodes.Ret);
            Forward(tb, "Update", "Tick");
            Forward(tb, "OnDestroy", "Gone");
            return tb.CreateType();
        }

        /// <summary>A Unity message of the emitted type that calls one of ours.</summary>
        static void Forward(TypeBuilder tb, string message, string to)
        {
            ILGenerator il = tb.DefineMethod(message, MethodAttributes.Public | MethodAttributes.HideBySig, typeof(void), Type.EmptyTypes).GetILGenerator();
            il.Emit(OpCodes.Call, typeof(Driver).GetMethod(to, BindingFlags.Public | BindingFlags.Static));
            il.Emit(OpCodes.Ret);
        }

        /// <summary>new GameObject("LocaForge.Locale") { hideFlags = HideAndDontSave }, DontDestroyOnLoad, AddComponent - by
        /// reflection over the interop UnityEngine.CoreModule.</summary>
        static void OwnObject()
        {
            const string core = "UnityEngine.CoreModule";
            Type go = Interop.Type("UnityEngine.GameObject", core), uo = Interop.Type("UnityEngine.Object", core), flags = Interop.Type("UnityEngine.HideFlags", core);
            if (go == null || uo == null || flags == null) throw new TypeLoadException("GameObject / Object / HideFlags are not in BepInEx's interop assemblies");
            ConstructorInfo make = go.GetConstructor(new[] { typeof(string) });
            MethodInfo keep = uo.GetMethod("DontDestroyOnLoad", BindingFlags.Public | BindingFlags.Static, null, new[] { uo }, null);
            PropertyInfo hide = uo.GetProperty("hideFlags", BindingFlags.Public | BindingFlags.Instance);
            if (make == null || keep == null || hide == null) throw new MissingMemberException("GameObject(string) / Object.DontDestroyOnLoad / Object.hideFlags");
            object obj = make.Invoke(new object[] { "LocaForge.Locale" });
            hide.SetValue(obj, Enum.ToObject(flags, 61));                               // HideFlags.HideAndDontSave
            keep.Invoke(null, new[] { obj });
            if (!ClassInjector.IsTypeRegisteredInIl2Cpp(type)) ClassInjector.RegisterTypeInIl2Cpp(type);
            object il2cppType = typeof(Il2CppType).GetMethod("From", new[] { typeof(Type) }).Invoke(null, new object[] { type });
            MethodInfo add = null;
            foreach (MethodInfo m in go.GetMethods(BindingFlags.Public | BindingFlags.Instance))
            {
                if (m.Name != "AddComponent" || m.IsGenericMethodDefinition) continue;
                ParameterInfo[] ps = m.GetParameters();
                if (ps.Length == 1 && ps[0].ParameterType.IsInstanceOfType(il2cppType)) { add = m; break; }
            }
            if (add == null) throw new MissingMethodException("GameObject.AddComponent(Type)");
            if (add.Invoke(obj, new[] { il2cppType }) == null) throw new InvalidOperationException("AddComponent gave no component");
        }

        static bool OnBepInEx()
        {
            try
            {
                if (IL2CPPChainloader.AddUnityComponent(type) == null) throw new InvalidOperationException("AddUnityComponent gave no component");
                onBepInEx = true;
                Where = "BepInEx's object";
                return true;
            }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: the driver can't go on BepInEx's object either: " + Interop.Err(e)); return false; }
        }
    }

    /// <summary>Takes back a hook Il2CppInterop put on the wrong function (DEF-277; Il2CppInterop #284). It looks for Unity's
    /// Class::GetDefaultFieldValue by a function's first bytes and detours the first match in GameAssembly.dll. In Windblown
    /// (Unity 6000.3) that is a method of the game: it takes three arguments, and the detour passes on two. Unity's own
    /// function is reached from the export il2cpp_field_static_get_value by direct calls; the game's methods never are,
    /// Unity calls them by pointer (the rule of Il2CppInterop PR #302). Not reached = the wrong one: its first bytes are
    /// put back from the file. The hook serves enums a mod adds and nothing else, and on a wrong function not even those.
    /// </summary>
    internal static class FieldValueHook
    {
        const string From = "il2cpp_field_static_get_value";
        const int Start = 32;                   // a detour rewrites fewer bytes than this at a function's start
        const int MinFunctions = 200, MaxFunctions = 20000;   // 11 games: 866 to 1328 reached; far from it = can't tell
        static bool done;

        /// <summary>Nothing when the library has set no hooks yet, then once.</summary>
        internal static void Check()
        {
            if (done) return;
            try
            {
                if (IntPtr.Size != 8 || !RuntimeInformation.IsOSPlatform(OSPlatform.Windows)) { done = true; return; }
                long at = Hooked();
                if (at == 0) return;
                done = true;
                foreach (ProcessModule m in Process.GetCurrentProcess().Modules)
                {
                    if (!string.Equals(m.ModuleName, "GameAssembly.dll", StringComparison.OrdinalIgnoreCase)) continue;
                    long lo = m.BaseAddress.ToInt64(), hi = lo + m.ModuleMemorySize;
                    if (at < lo || at >= hi) return;
                    if (Reaches(NativeLibrary.GetExport(m.BaseAddress, From).ToInt64(), at, lo, hi)) return;     // the right one
                    string where = "GameAssembly.dll+0x" + (at - lo).ToString("X", CultureInfo.InvariantCulture);
                    string error = PutBack(at, lo, m.FileName);
                    if (error == null) Plugin.Log.LogInfo("LocaForge.Locale: BepInEx's library had hooked a method of the game (" + where + ") instead of Unity's Class::GetDefaultFieldValue - the method is as it was again");
                    else Plugin.Log.LogWarning("LocaForge.Locale: BepInEx's library hooked a method of the game (" + where + ") instead of Unity's Class::GetDefaultFieldValue, and it can't be taken back: " + error);
                    return;
                }
            }
            catch (Exception e) { done = true; Plugin.Log.LogWarning("LocaForge.Locale: the hook of Class::GetDefaultFieldValue can't be checked: " + e.Message); }
        }

        /// <summary>The address Il2CppInterop hooked, 0 when it has not (or keeps it another way in this build).</summary>
        static long Hooked()
        {
            const BindingFlags any = BindingFlags.Static | BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
            Type helpers = typeof(ClassInjector).Assembly.GetType("Il2CppInterop.Runtime.Injection.InjectorHelpers");
            FieldInfo f = helpers == null ? null : helpers.GetField("GetFieldDefaultValueHook", any);
            object hook = f == null ? null : f.GetValue(null);
            if (hook == null) return 0;
            FieldInfo method = hook.GetType().BaseType.GetField("_method", any);        // made from the function's own address
            Delegate d = method == null ? null : method.GetValue(hook) as Delegate;
            return d == null ? 0 : Marshal.GetFunctionPointerForDelegate(d).ToInt64();
        }

        /// <summary>Is `to` called or jumped to, directly, from `from` or from anything that reaches - inside [lo, hi)?
        /// Also true when too few or too many functions were found to tell: the hook is then left alone.</summary>
        internal static bool Reaches(long from, long to, long lo, long hi)
        {
            HashSet<long> seen = new HashSet<long> { from };
            Queue<long> next = new Queue<long>();
            next.Enqueue(from);
            while (next.Count > 0 && seen.Count < MaxFunctions)
            {
                long at = next.Dequeue();
                if (at == to) return true;
                if (at < lo || at > hi - 4096) continue;            // the scanner reads on to a function's end
                foreach (IntPtr p in XrefScannerLowLevel.JumpTargets(new IntPtr(at), true))
                {
                    long t = p.ToInt64();
                    if (t >= lo && t < hi && seen.Add(t)) next.Enqueue(t);
                }
            }
            return seen.Contains(to) || seen.Count < MinFunctions || seen.Count >= MaxFunctions;
        }

        /// <summary>The function's first bytes as the file has them, written over the detour -> null, or why not.</summary>
        internal static string PutBack(long at, long lo, string file)
        {
            byte[] was = FileBytes(file, lo, at - lo, 2 * Start), now = new byte[2 * Start];
            if (was == null) return "its place in the file isn't found";
            Marshal.Copy(new IntPtr(at), now, 0, now.Length);
            int last = -1;
            for (int i = 0; i < now.Length; i++) if (now[i] != was[i]) last = i;
            if (last < 0) return null;
            if (last >= Start) return "the file's code isn't what runs";      // packed or changed by something else
            // MonoMod (BepInEx's own) makes the memory writable: this plugin holds no such call itself
            object native = AccessTools.Property(AccessTools.TypeByName("MonoMod.RuntimeDetour.DetourHelper"), "Native").GetValue(null, null);
            Type platform = AccessTools.TypeByName("MonoMod.RuntimeDetour.IDetourNativePlatform");
            object[] range = { new IntPtr(at), (uint)(last + 1) };
            platform.GetMethod("MakeWritable").Invoke(native, range);
            Marshal.Copy(was, 0, new IntPtr(at), last + 1);
            platform.GetMethod("MakeExecutable").Invoke(native, range);
            platform.GetMethod("FlushICache").Invoke(native, range);
            return null;
        }

        /// <summary>`count` bytes of the DLL's file at `rva`, by the section table of the DLL loaded at `lo`; null = in no section.</summary>
        static byte[] FileBytes(string file, long lo, long rva, int count)
        {
            long pe = lo + Marshal.ReadInt32(new IntPtr(lo + 0x3C));
            int sections = Marshal.ReadInt16(new IntPtr(pe + 6));
            long table = pe + 24 + Marshal.ReadInt16(new IntPtr(pe + 20));
            for (int i = 0; i < sections; i++)
            {
                long s = table + 40 * i;
                long va = (uint)Marshal.ReadInt32(new IntPtr(s + 12)), size = (uint)Marshal.ReadInt32(new IntPtr(s + 16)), raw = (uint)Marshal.ReadInt32(new IntPtr(s + 20));
                if (rva < va || rva + count > va + size) continue;
                byte[] bytes = new byte[count];
                using (FileStream f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    f.Seek(raw + rva - va, SeekOrigin.Begin);
                    int got = 0, n;
                    while (got < count && (n = f.Read(bytes, got, count - got)) > 0) got += n;
                    return got == count ? bytes : null;
                }
            }
            return null;
        }
    }

    /// <summary>locale.tsv: tab-separated lines, a field's backslash, tab, LF and CR escaped as \\ \t \n \r. The first line is
    /// "LocaForge.Locale<TAB>1"; then "source", "target", "native" (the language's own name); "T<TAB>system<TAB>group<TAB>key<TAB>text"
    /// per translated line; the last line "count<TAB>N" - a file with another number of lines is refused (cut short).</summary>
    internal sealed class LocaleData
    {
        // "Ukrainian" in Ukrainian, built from code points: this source stays ASCII whatever codepage csc reads it in
        internal static readonly string Ukrainian = new string(new char[] { (char)0x0423, (char)0x043A, (char)0x0440, (char)0x0430,
            (char)0x0457, (char)0x043D, (char)0x0441, (char)0x044C, (char)0x043A, (char)0x0430 });

        public string Source = "en", Target = "uk", Native;
        public int Count;
        /// <summary>system -> group -> key -> text</summary>
        public readonly Dictionary<string, Dictionary<string, Dictionary<string, string>>> Systems =
            new Dictionary<string, Dictionary<string, Dictionary<string, string>>>(StringComparer.Ordinal);

        public static LocaleData Read(string path, out string error)
        {
            error = null;
            string text;
            try { text = File.ReadAllText(path, new UTF8Encoding(false)); }
            catch (Exception e) { error = "the data file " + path + " could not be read: " + e.Message; return null; }
            var d = new LocaleData();
            int declared = -1;
            bool header = false;
            string[] lines = text.Split('\n');
            for (int n = 0; n < lines.Length; n++)
            {
                string line = lines[n];
                if (line.Length > 0 && line[line.Length - 1] == '\r') line = line.Substring(0, line.Length - 1);
                if (line.Length == 0) continue;
                string[] f = line.Split('\t');
                if (!header)
                {
                    if (f.Length < 2 || f[0] != "LocaForge.Locale" || f[1] != "1") { error = "not a LocaForge locale data file (version 1): " + path; return null; }
                    header = true;
                    continue;
                }
                if (f[0] == "T")
                {
                    if (f.Length != 5) { error = "the data file's line " + (n + 1) + " is not a translation (5 fields)"; return null; }
                    d.Add(Unescape(f[1]), Unescape(f[2]), Unescape(f[3]), Unescape(f[4]));
                    continue;
                }
                string v = f.Length > 1 ? Unescape(f[1]) : "";
                if (f[0] == "source") d.Source = v;
                else if (f[0] == "target") d.Target = v;
                else if (f[0] == "native") d.Native = v;
                else if (f[0] == "count") { if (!int.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out declared)) declared = -1; }
                // another key: a newer LocaForge's - ignored
            }
            if (!header) { error = "the data file is empty: " + path; return null; }
            if (declared != d.Count) { error = "the data file is incomplete: " + d.Count + " lines, " + declared + " expected"; return null; }
            if (string.IsNullOrEmpty(d.Target)) { error = "the data file names no target language"; return null; }
            if (string.IsNullOrEmpty(d.Native)) d.Native = Ukrainian;
            return d;
        }

        void Add(string system, string group, string key, string text)
        {
            Dictionary<string, Dictionary<string, string>> groups;
            if (!Systems.TryGetValue(system, out groups)) { groups = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal); Systems[system] = groups; }
            Dictionary<string, string> keys;
            if (!groups.TryGetValue(group, out keys)) { keys = new Dictionary<string, string>(StringComparer.Ordinal); groups[group] = keys; }
            keys[key] = text;
            Count++;
        }

        internal static string Unescape(string s)
        {
            if (s.IndexOf('\\') < 0) return s;
            var sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c != '\\' || i + 1 >= s.Length) { sb.Append(c); continue; }
                char n = s[++i];
                if (n == 'n') sb.Append('\n');
                else if (n == 't') sb.Append('\t');
                else if (n == 'r') sb.Append('\r');
                else sb.Append(n);
            }
            return sb.ToString();
        }

        public string Summary()
        {
            var parts = new List<string>();
            foreach (var s in Systems) { int n = 0; foreach (var g in s.Value) n += g.Value.Count; parts.Add(s.Key + " " + n + " in " + s.Value.Count + " groups"); }
            return Plugin.Join(parts, 10);
        }
    }

    /// <summary>The player's last choice: state.txt, "last=" (a language code, "uk" = Ukrainian on the next start) and
    /// "previous=" (the language the hotkey goes back to - never Russian: Plugin.Back). LocaForge installs it with "last=uk":
    /// the first start is Ukrainian.</summary>
    internal sealed class State
    {
        string path;
        public string Last, Previous;

        public static State Read(string path)
        {
            var s = new State();
            s.path = path;
            try
            {
                foreach (string raw in File.ReadAllLines(path))
                {
                    string line = raw.Trim();
                    int i = line.IndexOf('=');
                    if (line.StartsWith("#") || i <= 0) continue;
                    string k = line.Substring(0, i).Trim(), v = line.Substring(i + 1).Trim();
                    if (v.Length == 0) v = null;
                    if (k == "last") s.Last = v; else if (k == "previous") s.Previous = v;
                }
            }
            catch (Exception) { }                                  // none yet: the first start
            return s;
        }

        public void Save()
        {
            try { File.WriteAllText(path, "# LocaForge.Locale: the language last chosen in the game (uk = Ukrainian on the next start)\nlast=" + (Last ?? "") + "\nprevious=" + (Previous ?? "") + "\n"); }
            catch (Exception e) { Plugin.Log.LogWarning("LocaForge.Locale: the choice could not be saved: " + e.Message); }
        }
    }

    /// <summary>The start rule: the game's own re-apply of its saved language AFTER the restore window. Morbid Metal
    /// (the IL2CPP check, 2026-12-03) set its saved PlayerPrefs language again ~21 s after the plugin's switch, outside
    /// the 15 s window - so it was taken for the player's choice and English stayed. Once the plugin itself has selected
    /// Ukrainian this start (Switched), the FIRST change back to the language the game had before that switch decides:
    /// within Within seconds of the plugin's start, while the remembered choice is Ukrainian, it is the game's - Ukrainian
    /// is put back, once. Input is not judged: the game re-applies on entering its main menu, and the player's own press
    /// that leaves the warning screen starts that - 2.5-3 s before the re-apply in the second check, so the first
    /// version's "no key, click or gamepad button for 3 s before it" took it for the player's (dropped by the author,
    /// 2026-12-03). The cost: a player whose own first change back to that language comes within Within seconds gets
    /// Ukrainian once more - the next pick stays. Either way that first change back spends the rule (so does one the
    /// restore window answered - Answered): every later change is the player's. The restore window is a rule of its own
    /// and stays as it is. LastInput words the last key, click or gamepad button for the log - seen, not judged. Pure -
    /// no Unity: test/separate-locale.test.mjs compiles this class with csc and runs it.</summary>
    internal sealed class StartRule
    {
        public const float Within = 90f;        // seconds after the plugin's start
        readonly float startedAt;
        string from;                            // the game's language before the plugin's first switch this start
        bool armed, spent;

        public StartRule(float startedAt) { this.startedAt = startedAt; }

        /// <summary>The plugin itself selected Ukrainian; `before` = the game's language then. Only the first one counts.</summary>
        public void Switched(string before)
        {
            if (armed || spent || string.IsNullOrEmpty(before)) return;
            from = before;
            armed = true;
        }

        /// <summary>The restore window answered a change to `code`: when it was the first change back, the rule is spent.</summary>
        public void Answered(string code) { if (armed && !spent && Is(code, from)) spent = true; }

        /// <summary>A change to `code` (not Ukrainian, not one the plugin made) at `now`; `rememberedUk` = the remembered
        /// choice is Ukrainian. True = the game's re-apply: put Ukrainian back. `note` says which way the rule decided and
        /// why; null when it isn't concerned (not armed, spent, or not a change back to the start language).</summary>
        public bool Judge(string code, float now, bool rememberedUk, out string note)
        {
            note = null;
            if (!armed || spent || !Is(code, from)) return false;
            spent = true;
            string after = Secs(now - startedAt) + " s after the start";
            if (!rememberedUk) { note = "the start rule: the remembered choice isn't Ukrainian"; return false; }
            if (now - startedAt > Within) { note = "the start rule: " + after + ", later than " + Secs(Within) + " s"; return false; }
            note = "the start rule: the first change back to '" + from + "', " + after;
            return true;
        }

        /// <summary>For the log at each language change: the last key, click or gamepad button - `kind` ("a key", "a click",
        /// "a gamepad button") at `at` (null or negative: none seen yet) - and how long before `now` it came.</summary>
        public static string LastInput(string kind, float at, float now)
        {
            if (kind == null || at < 0f) return "no key, click or gamepad button seen since the start";
            return "the last input: " + kind + ", " + (now - at).ToString("0.0", CultureInfo.InvariantCulture) + " s before";
        }

        /// <summary>Waiting for the first change back (for the log).</summary>
        public bool Armed { get { return armed && !spent; } }
        public string From { get { return from; } }

        static bool Is(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
        static string Secs(float s) { return s.ToString("0", CultureInfo.InvariantCulture); }
    }

    /// <summary>XUnity.AutoTranslator has no public on/off that lasts (DisableAutoTranslator is undone by its own Update
    /// every frame), so its translated mode - what Alt+T flips - is driven through its internals: the static
    /// AutoTranslationPlugin.Current, the private bool _isInTranslatedMode, the internal ToggleTranslation() (5.6.x).
    /// A member missing (another XUnity) -> said once in the log, XUnity left as it is (on).</summary>
    internal static class XUnityOverlay
    {
        static bool looked, missing;
        static FieldInfo current, mode;
        static MethodInfo toggle;

        /// <returns>1 = as wanted, 0 = XUnity not up yet (ask again), -1 = it can't be driven (left as it is)</returns>
        public static int Set(bool on)
        {
            if (!looked) { looked = true; Find(); }
            if (missing) return -1;
            object plugin = current.GetValue(null);
            if (plugin == null) return 0;
            if ((bool)mode.GetValue(plugin) != on)
            {
                toggle.Invoke(plugin, null);
                Plugin.Log.LogInfo("LocaForge.Locale: XUnity's text overlay " + (on ? "on (Ukrainian)" : "off (another language)"));
            }
            return 1;
        }

        static void Find()
        {
            Type t = null;
            foreach (Assembly asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                try { t = asm.GetType("XUnity.AutoTranslator.Plugin.Core.AutoTranslationPlugin", false); } catch (Exception) { }
                if (t != null) break;
            }
            if (t == null) { missing = true; Plugin.Log.LogInfo("LocaForge.Locale: XUnity.AutoTranslator is not loaded - no overlay to switch"); return; }
            const BindingFlags any = BindingFlags.Public | BindingFlags.NonPublic;
            current = t.GetField("Current", any | BindingFlags.Static);
            mode = t.GetField("_isInTranslatedMode", any | BindingFlags.Instance);
            toggle = t.GetMethod("ToggleTranslation", any | BindingFlags.Instance, null, Type.EmptyTypes, null);
            if (current == null || mode == null || mode.FieldType != typeof(bool) || toggle == null)
            {
                missing = true;
                Plugin.Log.LogWarning("LocaForge.Locale: XUnity's translated mode can't be switched (Current / _isInTranslatedMode / ToggleTranslation not found in this XUnity) - its overlay stays on in every language");
            }
        }
    }

    /// <summary>One localization system of the game. The host asks Init() every frame until it says Ukrainian is
    /// registered; the adapter reports every change of the selected language through Host.OnChanged.</summary>
    internal abstract class Adapter
    {
        protected readonly Plugin Host;
        public bool Failed, Ready;
        protected Adapter(Plugin host) { Host = host; }
        public abstract string Name { get; }
        /// <summary>In the plugin's Awake - before the game's first scene: a hook that has to be in place early.</summary>
        public virtual void Early() { }
        /// <summary>True once Ukrainian is registered and the selected language can be read (asked every frame until then).</summary>
        public abstract bool Init();
        /// <summary>Every frame once ready: new sources / tables, a change of the selected language (a polling system).</summary>
        public virtual void Tick() { }
        /// <summary>A scene was loaded: it may bring sources / tables of its own.</summary>
        public virtual void OnScene() { }
        /// <summary>Its language list is the game's menu (the first ready system is; a second system - Dialogue System
        /// wired to I2 - follows the game's own wiring).</summary>
        public virtual bool CanSelect { get { return true; } }
        /// <summary>A polling system's change of language: told to the host when this system is the menu's.</summary>
        protected void Changed(string code) { if (Host.Primary == null || Host.Primary == this) Host.OnChanged(code); }
        /// <summary>What it is waiting for while not ready (the log's every-10-seconds line).</summary>
        public virtual string Waiting { get { return "its texts are not loaded yet"; } }
        /// <summary>The selected language's code; null while the system doesn't know yet.</summary>
        public abstract string Current { get; }
        public abstract string SourceCode { get; }
        public abstract bool Has(string code);
        public abstract bool Select(string code);
    }

    /// <summary>The localization systems the plugin knows, found by the types BepInEx's interop assemblies DEFINE
    /// (BepInEx/interop/*.dll, their metadata read with System.Reflection.Metadata - nothing is loaded for it): the
    /// IL2CPP twin of locale.mjs's localeSystems - a system's types live wherever the game compiled them
    /// (Assembly-CSharp, -firstpass, I2.dll...), so never by a file name. Il2CppInterop may prefix a game's namespace
    /// with "Il2Cpp" (its prefix mode): both are looked for.</summary>
    internal static class Systems
    {
        internal sealed class Found { public string Id, Label, Type, File; }

        static readonly string[] Ids = { "ul", "i2", "ds" };
        static readonly string[] Labels = { "Unity Localization", "I2 Localization", "Dialogue System" };
        static readonly string[] Namespaces = { "UnityEngine.Localization.Settings", "I2.Loc", "PixelCrushers.DialogueSystem" };
        static readonly string[] Names = { "LocalizationSettings", "LocalizationManager", "DialogueManager" };

        public static List<Found> Detect(string interop)
        {
            var found = new Found[Ids.Length];
            string[] files;
            try { files = Directory.GetFiles(interop, "*.dll"); }
            catch (Exception e)
            {
                Plugin.Log.LogWarning("LocaForge.Locale: BepInEx's interop assemblies can't be listed (" + e.Message + ") - no localization system found");
                return new List<Found>();
            }
            Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            foreach (string file in files)
            {
                try
                {
                    using (FileStream fs = File.OpenRead(file))
                    using (var pe = new PEReader(fs))
                    {
                        if (!pe.HasMetadata) continue;
                        MetadataReader md = pe.GetMetadataReader();
                        foreach (TypeDefinitionHandle h in md.TypeDefinitions)
                        {
                            TypeDefinition td = md.GetTypeDefinition(h);
                            for (int i = 0; i < Ids.Length; i++)
                            {
                                if (found[i] != null || !md.StringComparer.Equals(td.Name, Names[i])) continue;
                                string ns = md.GetString(td.Namespace);
                                if (ns == Namespaces[i] || ns == "Il2Cpp" + Namespaces[i])
                                    found[i] = new Found { Id = Ids[i], Label = Labels[i], Type = ns + "." + Names[i], File = file };
                            }
                        }
                    }
                }
                catch (Exception) { }                                  // not a .NET assembly: not one of BepInEx's
            }
            var list = new List<Found>();
            foreach (Found f in found) if (f != null) list.Add(f);
            if (list.Count == 0)
                Plugin.Log.LogInfo("LocaForge.Locale: none of Unity Localization, I2 Localization, Dialogue System is in BepInEx's interop assemblies (" + files.Length + " in " + interop + ")");
            return list;
        }

        // -- Unity Localization on IL2CPP: UlAdapter below (step 2) -------------------------------------------------
        // What the recon (step 0, 2026-12-03: Morbid Metal, Windblown; .agent/context/deferred-work.md -> U3 -> IL2CPP)
        // set for it. The Mono adapter's way (our own IResourceLocator + ResourceProviderBase) needs managed classes that
        // implement interop interfaces - untried here. Proven: reflection over the interop types,
        // Locale.CreateLocale + LocalesProvider.AddLocale, ScriptableObject.CreateInstance(Il2CppType.From(StringTable))
        // + AddEntry, ResourceManager.CreateCompletedOperation + LocalizedDatabase.RegisterCompletedTableOperation, Harmony
        // postfixes on UL's interop methods (the shared-generic LocalizedDatabase`2 too), SelectedLocaleChanged through
        // DelegateSupport.ConvertDelegate, SelectedLocale = uk.
        //  - NEVER read UL's internal dictionaries through interop: TableOperations (a Dictionary keyed by an interop
        //    ValueTuple<LocaleIdentifier, string>) asked with an interop tuple key -> AccessViolationException inside
        //    il2cpp_runtime_invoke, and the game hangs (Morbid Metal, launch 1).
        //  - Tables registered BEFORE the switch die at it: UL drops its table operations on a locale change, and the
        //    English SharedTableData they pointed to is unloaded ("The Table ..._uk does not have a SharedTableData";
        //    Windblown: GetTableAsync(.., uk) -> Succeeded, null for all 19; the screen showed key ids). So serve uk ON
        //    DEMAND AFTER the switch: on the game's own GetTableAsync(ref, uk) (a Harmony postfix on LocalizedDatabase`2)
        //    or after each SelectedLocaleChanged, give each uk table the SharedTableData of the English table loaded
        //    THEN, hold that English handle (Acquire) so its bundle stays, register it, return it.
        //  - Switch only after the first scene finished loading and never inside a load (Plugin.CanSwitch already
        //    waits): Windblown hung on a scene change ~30 s after a switch while uk had no tables.
        //  - A Unity object made here is held only by CoreCLR, which Unity's asset GC doesn't see: give it hideFlags
        //    DontUnloadUnusedAsset (32), or it is unloaded under us.
        //  - The game's own restore of its saved language is the core's (OnChanged: the restore window, and the start
        //    rule - StartRule): Morbid Metal went back to EN by itself 32 s after the recon's switch, ~21 s after step 2's.

        /// <summary>The adapter for a system found, or null: Unity Localization ("ul", UlAdapter below - step 2); I2 and
        /// Dialogue System have none yet (the Node side offers only what is here: locale.mjs IL2CPP_ADAPTERS).</summary>
        public static Adapter Make(Found f, Plugin host)
        {
            if (f.Id == "ul") return new UlAdapter(host);
            return null;
        }
    }

    /// <summary>Unity Localization on IL2CPP (step 2), everything by reflection over the interop types. Before "uk" is
    /// in the game's list: the English string tables are loaded (GetAllTables) and HELD (Acquire - UL releases every
    /// table at a language switch, and the English SharedTableData our tables point to would be unloaded with them:
    /// Windblown's recon), a Ukrainian copy of each is made (every English entry, ours over it by the entry id, IsSmart
    /// copied), and a Harmony prefix goes on LocalizedDatabase`2.GetTableAsync. Then "uk" is added. The tables are
    /// served ON DEMAND: the game's first GetTableAsync for Ukrainian after each switch registers every one of them
    /// (ResourceManager.CreateCompletedOperation + RegisterCompletedTableOperation - by name and by GUID, so a later ask
    /// either way finds ours) BEFORE UL looks the table up, each pointed at the English SharedTableData loaded at that
    /// moment. UL never replaces a table it has already answered (a completed operation with no table stays until the
    /// next switch; ReleaseTable leaves one with no table alone): an answer that isn't ours (the postfix sees it) is
    /// refreshed by selecting English and Ukrainian again once the game is free. UL's internal dictionaries are never
    /// read (the recon's AccessViolation). Asset tables (localized pictures, fonts) are not served: "uk" falls back to
    /// English for them, as the game's own locales do (Fallback - DEF-268).</summary>
    internal sealed class UlAdapter : Adapter
    {
        const string Lib = "Unity.Localization";
        readonly Dictionary<string, Dictionary<long, string>> lines = new Dictionary<string, Dictionary<long, string>>(StringComparer.Ordinal);
        int entries, badKeys;

        /// <summary>One English string table, held, and our Ukrainian copy of it.</summary>
        sealed class Table
        {
            public string Name;
            public object English, Uk, Op;     // the English StringTable, ours, ours's operation in this language session
            public int Mine;
        }

        readonly List<Table> tables = new List<Table>();
        readonly HashSet<IntPtr> ours = new HashSet<IntPtr>();
        readonly HashSet<string> said = new HashSet<string>(StringComparer.Ordinal);
        Type tLS, tLocale, tLocalesProvider, tDb2, tStringTable, tStringEntry, tTableRef, tRM, tAddressables, tSO, tUObject;
        object provider, uk, source, db, rm, warm, firstOp;
        IntPtr ukPtr, dbPtr, assetDbPtr, seenPtr;
        string seenCode;
        int stage, sessions, refreshes;
        string waiting = "Unity Localization's settings are not loaded yet";
        bool registered, quiet, stale;
        float quietUntil, staleAt, refreshedAt = -100f;
        MethodInfo createOp, registerOp, alive;
        object il2cppStringTable;
        Harmony harmony;

        static UlAdapter live;                 // the adapter the hook serves
        static bool busy;                      // our own calls into UL: the hook stays out

        public UlAdapter(Plugin host) : base(host)
        {
            Dictionary<string, Dictionary<string, string>> groups;
            if (!host.Data.Systems.TryGetValue("ul", out groups)) return;
            foreach (var g in groups)
            {
                var t = new Dictionary<long, string>();
                foreach (var e in g.Value)
                {
                    long id;
                    if (long.TryParse(e.Key, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out id)) { t[id] = e.Value; entries++; }
                    else badKeys++;
                }
                if (t.Count > 0) lines[g.Key] = t;
            }
        }

        public override string Name { get { return "Unity Localization"; } }
        public override string Waiting { get { return waiting; } }

        static void Say(string s) { Plugin.Log.LogInfo("LocaForge.Locale: " + s); }
        static void Warn(string s) { Plugin.Log.LogWarning("LocaForge.Locale: " + s); }

        /// <summary>A trouble inside the game's own calls (the hook): said once per kind, never thrown into the game.</summary>
        void Trouble(string what, Exception e)
        {
            string m = what + ": " + Interop.Err(e);
            if (said.Add(m)) Plugin.Log.LogError("LocaForge.Locale: Unity Localization, " + m);
        }

        // ---------------------------------------------------------------- set-up, a step a frame
        public override bool Init()
        {
            if (registered) return true;
            if (Failed) return false;
            if (stage == 0) { Locales(); return false; }
            if (stage == 1) return English();
            return false;
        }

        /// <summary>Step 1: the settings and the game's locale list (its preload done: the list is cleared and filled
        /// then); our "uk" refused when the game has its own; the English found; its string tables asked for and held.</summary>
        void Locales()
        {
            if (tLS == null)
            {
                tLS = Interop.Type("UnityEngine.Localization.Settings.LocalizationSettings", Lib);
                tLocale = Interop.Type("UnityEngine.Localization.Locale", Lib);
                tLocalesProvider = Interop.Type("UnityEngine.Localization.Settings.LocalesProvider", Lib);
                tDb2 = Interop.Type("UnityEngine.Localization.Settings.LocalizedDatabase`2", Lib);
                tStringTable = Interop.Type("UnityEngine.Localization.Tables.StringTable", Lib);
                tStringEntry = Interop.Type("UnityEngine.Localization.Tables.StringTableEntry", Lib);
                tTableRef = Interop.Type("UnityEngine.Localization.Tables.TableReference", Lib);
                tRM = Interop.Type("UnityEngine.ResourceManagement.ResourceManager", "Unity.ResourceManager");
                tAddressables = Interop.Type("UnityEngine.AddressableAssets.Addressables", "Unity.Addressables");
                tSO = Interop.Type("UnityEngine.ScriptableObject", "UnityEngine.CoreModule");
                tUObject = Interop.Type("UnityEngine.Object", "UnityEngine.CoreModule");
                var missing = new List<string>();
                foreach (var kv in new[] { new KeyValuePair<string, Type>("LocalizationSettings", tLS), new KeyValuePair<string, Type>("Locale", tLocale),
                    new KeyValuePair<string, Type>("LocalizedDatabase`2", tDb2), new KeyValuePair<string, Type>("StringTable", tStringTable),
                    new KeyValuePair<string, Type>("StringTableEntry", tStringEntry), new KeyValuePair<string, Type>("TableReference", tTableRef),
                    new KeyValuePair<string, Type>("ResourceManager", tRM), new KeyValuePair<string, Type>("Addressables", tAddressables),
                    new KeyValuePair<string, Type>("ScriptableObject", tSO), new KeyValuePair<string, Type>("UnityEngine.Object", tUObject) })
                    if (kv.Value == null) missing.Add(kv.Key);
                if (missing.Count > 0) { Failed = true; Plugin.Log.LogError("LocaForge.Locale: Unity Localization's types are not in BepInEx's interop assemblies: " + Plugin.Join(missing, 20)); return; }
                Say("Unity Localization: " + lines.Count + " of our tables, " + entries + " lines" + (badKeys > 0 ? " (" + badKeys + " whose key is not a table entry id - left out)" : ""));
            }
            if (!(bool)Interop.GetStatic(tLS, "HasSettings")) { waiting = "the game's localization settings are not loaded yet"; return; }
            object p = Interop.GetStatic(tLS, "AvailableLocales");
            if (p == null) { waiting = "the game has no locales provider yet"; return; }
            object lp = tLocalesProvider != null ? Interop.Cast(p, tLocalesProvider, true) : null;
            if (lp != null)
            {
                object pre = null;
                try { pre = Interop.Get(lp, "PreloadOperation"); } catch (Exception) { }
                if (pre != null && Interop.Valid(pre) && !(bool)Interop.Get(pre, "IsDone")) { waiting = "the game's locale list is loading"; return; }
            }
            provider = lp ?? p;
            if (Interop.Count(Interop.Get(provider, "Locales")) == 0) { waiting = "the game's locale list is empty so far"; return; }
            string own = null;   // by the base, as I2 / DS and the install's check: an update's uk-UA counts (inventory 8 #4)
            foreach (object l in LocaleList()) { string c = Code(l); if (Plugin.LangIs(c, Host.Uk)) { own = c; break; } }
            if (own != null)
            {
                Failed = true;
                Warn("the game has its own '" + own + "' locale - LocaForge's tables stay out");
                return;
            }
            source = Exact(Host.Data.Source);
            if (source == null) foreach (object l in LocaleList()) { string c = Code(l); if (c != null && c.StartsWith("en", StringComparison.OrdinalIgnoreCase)) { source = l; break; } }
            if (source == null) { Failed = true; Plugin.Log.LogError("LocaForge.Locale: the game has no English locale ('" + Host.Data.Source + "') to build the Ukrainian tables from"); return; }
            db = Interop.GetStatic(tLS, "StringDatabase");
            if (db == null) { waiting = "the game has no string database yet"; return; }
            dbPtr = Interop.Ptr(db);
            try { assetDbPtr = Interop.Ptr(Interop.GetStatic(tLS, "AssetDatabase")); } catch (Exception) { }
            rm = Interop.GetStatic(tAddressables, "ResourceManager");
            Say("the game's locales: " + ListLocales() + "; English = '" + Code(source) + "' - its string tables are loaded and held");
            object all = Interop.Call(db, null, "GetAllTables", new[] { source });
            // held at once: UL releases this operation the frame after it completes
            warm = Hold(all, "the English tables") ?? all;
            stage = 1;
            waiting = "the game's English string tables are loading";
        }

        /// <summary>Step 2: the English tables loaded - each held, our copy made; the hook; then "uk" into the list.</summary>
        bool English()
        {
            if (!Interop.Done(warm)) return false;
            object list = Interop.Get(warm, "Result");
            if (list == null) { Failed = true; Plugin.Log.LogError("LocaForge.Locale: the English string tables did not load (" + Interop.Status(warm) + ")"); return false; }
            int n;
            try { n = Interop.Count(list); }
            catch (Exception)
            {
                Type listT = Interop.Type("Il2CppSystem.Collections.Generic.List`1", "Il2Cppmscorlib").MakeGenericType(tStringTable);
                list = Interop.Cast(list, listT);
                n = Interop.Count(list);
            }
            var names = new List<string>();
            for (int i = 0; i < n; i++)
            {
                object t = Interop.Cast(Interop.Item(list, i), tStringTable);
                if (t == null) continue;
                string name = (string)Interop.Get(t, "TableCollectionName");
                if (string.IsNullOrEmpty(name) || tables.Exists(x => x.Name == name)) continue;
                // the table's own operation (UL made it for GetAllTables), held: the English stays loaded at every switch
                try { Hold(Interop.Call(db, null, "GetTableAsync", new[] { TableRef(name), source }, ps => ps.Length == 2 && ps[0].ParameterType == tTableRef), "the English table '" + name + "'"); }
                catch (Exception e) { Warn("the English table '" + name + "' can't be held: " + Interop.Err(e)); }
                tables.Add(new Table { Name = name, English = t });
                names.Add(name);
            }
            Say("the game's English string tables: " + tables.Count + " (" + Plugin.Join(names, 30) + "), held");
            if (tables.Count == 0) { Failed = true; Plugin.Log.LogError("LocaForge.Locale: the game has no English string tables - nothing to make Ukrainian ones from"); return false; }
            var missing = new List<string>();
            foreach (string name in lines.Keys) if (!names.Contains(name)) missing.Add(name);
            if (missing.Count > 0) Warn("not among the game's string tables (left out): " + Plugin.Join(missing, 20));

            // "uk" made now (our tables carry its identifier), into the game's list only once everything is in place
            uk = Interop.Call(null, tLocale, "CreateLocale", new object[] { Host.Uk }, ps => ps[0].ParameterType == typeof(string));
            Interop.Set(uk, "LocaleName", Host.Data.Native);
            Interop.Set(uk, "name", Host.Data.Native + " (" + Host.Uk + ")");
            KeepLoaded(uk);
            Fallback();
            ukPtr = Interop.Ptr(uk);
            il2cppStringTable = typeof(Il2CppType).GetMethod("From", new[] { typeof(Type) }).Invoke(null, new object[] { tStringTable });
            int mine = 0;
            foreach (Table t in tables) { Build(t); mine += t.Mine; }
            foreach (MethodInfo m in tRM.GetMethods(BindingFlags.Public | BindingFlags.Instance))
                if (m.Name == "CreateCompletedOperation" && m.IsGenericMethodDefinition && m.GetParameters().Length == 2 && m.GetParameters()[1].ParameterType == typeof(string)) { createOp = m.MakeGenericMethod(tStringTable); break; }
            foreach (MethodInfo m in db.GetType().GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.FlattenHierarchy))
                if (m.Name == "RegisterCompletedTableOperation" && m.GetParameters().Length == 1) { registerOp = m; break; }
            if (createOp == null || registerOp == null) { Failed = true; Plugin.Log.LogError("LocaForge.Locale: ResourceManager.CreateCompletedOperation<T> / LocalizedDatabase.RegisterCompletedTableOperation are not in the interop"); return false; }
            if (!Hook()) { Failed = true; return false; }
            Interop.Call(provider, null, "AddLocale", new[] { uk });
            Subscribe();
            object sel = Selected();
            if (sel != null) { seenPtr = Interop.Ptr(sel); seenCode = Code(sel); }
            live = this;
            registered = true;
            Say(Host.Uk + " registered, " + tables.Count + " tables, " + mine + " entries in Ukrainian of our " + entries + " lines (English = '" + Code(source)
                + "'; served when the game asks for them); the game's locales now: " + ListLocales());
            return true;
        }

        /// <summary>English as "uk"'s fallback locale (DEF-268): what UL has no Ukrainian of - an asset table's picture or font,
        /// which this plugin doesn't serve - comes from English, the way the game's own locales get it (Windblown: every
        /// locale but English has a FallbackLocale of English; its logo is in asset tables for en / ko / zh only, so "uk"
        /// without one got no sprite and the title was a white box). Our string tables have every entry, so no line of
        /// ours falls back. A failure is said and leaves "uk" as before.</summary>
        void Fallback()
        {
            try
            {
                Type fb = Interop.Type("UnityEngine.Localization.Metadata.FallbackLocale", Lib), meta = Interop.Type("UnityEngine.Localization.Metadata.IMetadata", Lib);
                if (fb == null || meta == null) throw new TypeLoadException("FallbackLocale / IMetadata are not in the interop");
                ConstructorInfo with = fb.GetConstructor(new[] { tLocale });
                object f;
                if (with != null) f = with.Invoke(new[] { source });
                else { f = fb.GetConstructor(Type.EmptyTypes).Invoke(null); Interop.Set(f, "Locale", source); }
                Interop.Call(Interop.Get(uk, "Metadata"), null, "AddMetadata", new[] { Interop.Cast(f, meta) });
                Say("'" + Host.Uk + "' falls back to '" + Code(source) + "' for what Unity Localization has no Ukrainian of (a localized picture or font)");
            }
            catch (Exception e) { Warn("'" + Host.Uk + "' can't be given '" + Code(source) + "' as its fallback (" + Interop.Err(e) + ") - a localized picture or font with no Ukrainian stays empty"); }
        }

        /// <summary>Our Ukrainian copy of one English table: every entry the English has (an untranslated one keeps its
        /// English), ours over it by the entry id, IsSmart copied; hideFlags DontUnloadUnusedAsset (only CoreCLR holds it).</summary>
        void Build(Table t)
        {
            object shared = Interop.Get(t.English, "SharedData");
            object so = Interop.Call(null, tSO, "CreateInstance", new[] { il2cppStringTable }, ps => ps[0].ParameterType != typeof(string));
            object to = Interop.Cast(so, tStringTable);
            Interop.Set(to, "name", t.Name + "_" + Host.Uk);
            KeepLoaded(to);
            Interop.Set(to, "SharedData", shared);
            Interop.Set(to, "LocaleIdentifier", Interop.Get(uk, "Identifier"));
            Dictionary<long, string> mine;
            lines.TryGetValue(t.Name, out mine);
            object list = Interop.Get(shared, "Entries");
            int n = Interop.Count(list), copied = 0, translated = 0;
            MethodInfo getEntry = tStringTable.GetMethod("GetEntry", new[] { typeof(long) });
            MethodInfo add = tStringTable.GetMethod("AddEntry", new[] { typeof(long), typeof(string) });
            PropertyInfo value = tStringEntry.GetProperty("Value"), smart = tStringEntry.GetProperty("IsSmart");
            if (getEntry == null || add == null || value == null || smart == null) throw new MissingMethodException("StringTable.GetEntry(long) / AddEntry(long, string), StringTableEntry.Value / IsSmart");
            PropertyInfo id = null;
            var seen = new HashSet<long>();
            for (int i = 0; i < n; i++)
            {
                object se = Interop.Item(list, i);
                if (se == null) continue;
                if (id == null) id = se.GetType().GetProperty("Id");
                long key = (long)id.GetValue(se);
                object en = getEntry.Invoke(t.English, new object[] { key });
                if (en == null) continue;
                seen.Add(key);
                string text = null;
                bool ours = mine != null && mine.TryGetValue(key, out text) && !string.IsNullOrEmpty(text);
                if (!ours) text = (string)value.GetValue(en);
                object made = add.Invoke(to, new object[] { key, text });
                if (made != null && (bool)smart.GetValue(en)) smart.SetValue(made, true);
                copied++;
                if (ours) translated++;
            }
            int gone = 0;
            if (mine != null) foreach (long k in mine.Keys) if (!seen.Contains(k)) gone++;
            t.Uk = to;
            t.Mine = translated;
            ours.Add(Interop.Ptr(to));
            Say("table '" + t.Name + "': " + copied + " entries, " + translated + " in Ukrainian" + (gone > 0 ? ", " + gone + " of our lines are no longer in the game" : ""));
        }

        // ---------------------------------------------------------------- the hook on GetTableAsync
        bool Hook()
        {
            try
            {
                Type sdb = tDb2.MakeGenericType(tStringTable, tStringEntry);
                MethodInfo target = sdb.GetMethod("GetTableAsync", BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly, null, new[] { tTableRef, tLocale }, null);
                if (target == null) throw new MissingMethodException("LocalizedDatabase<StringTable, StringTableEntry>.GetTableAsync(TableReference, Locale)");
                const BindingFlags st = BindingFlags.Static | BindingFlags.NonPublic;
                harmony = new Harmony(Plugin.Id);
                harmony.Patch(target, prefix: new HarmonyMethod(typeof(UlAdapter).GetMethod("Before", st)), postfix: new HarmonyMethod(typeof(UlAdapter).GetMethod("After", st)));
                Say("LocalizedDatabase.GetTableAsync hooked: the Ukrainian tables are registered when the game asks for one");
                return true;
            }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: LocalizedDatabase.GetTableAsync can't be hooked - Ukrainian is not added: " + Interop.Err(e)); return false; }
        }

        /// <summary>Before UL looks a table up: an ask for Ukrainian with our tables not registered in this language
        /// session (UL released them at a switch, or none yet) registers them all first.</summary>
        static void Before(object __instance, object[] __args, out bool __state)
        {
            __state = false;
            UlAdapter a = live;
            if (a == null || busy || a.Failed) return;
            busy = true;
            try { __state = a.Asking(__instance, __args); }
            catch (Exception e) { a.Trouble("serving a table", e); }
            finally { busy = false; }
        }

        /// <summary>After it: what the game got for Ukrainian is ours - or it is noted, and refreshed when the game is free.</summary>
        static void After(object[] __args, object __result, bool __state)
        {
            UlAdapter a = live;
            if (!__state || a == null || busy) return;
            busy = true;
            try { a.Answered(__args, __result); }
            catch (Exception e) { a.Trouble("checking a table", e); }
            finally { busy = false; }
        }

        bool Asking(object inst, object[] args)
        {
            IntPtr p = Interop.Ptr(inst);
            bool isUk = IsUk(args.Length > 1 ? args[1] : null);
            if (p != dbPtr)
            {
                // LocalizedDatabase`2's code is shared: the asset database comes here too
                if (isUk && p == assetDbPtr && p != IntPtr.Zero && said.Add("asset:" + NameOf(args[0])))
                    Say("the game asks for the asset table '" + (NameOf(args[0]) ?? "(by GUID)") + "' in Ukrainian - asset tables are not served on IL2CPP: UL gives what it has, else the fallback's (English)");
                return false;
            }
            if (!isUk) return false;
            string name = NameOf(args[0]);
            if (!Registered(name)) Serve(name);
            return true;
        }

        /// <summary>Our tables are registered in this language session: UL released them (all at a switch) when the
        /// operation we registered is no longer valid - the one for this name, or the first one for an ask by GUID.</summary>
        bool Registered(string name)
        {
            if (firstOp == null) return false;
            object op = firstOp;
            if (name != null) foreach (Table t in tables) if (t.Name == name && t.Op != null) { op = t.Op; break; }
            return Interop.Valid(op);
        }

        void Serve(string name)
        {
            var w = Stopwatch.StartNew();
            int n = 0;
            firstOp = null;
            Host.doing = "registering the Ukrainian tables ('" + (name ?? "a table by GUID") + "' asked for)";
            foreach (Table t in tables)
            {
                t.Op = null;
                try
                {
                    object shared = Interop.Get(t.English, "SharedData");
                    if (!Alive(t.English) || !Alive(shared)) { Again(t); continue; }
                    if (!Alive(t.Uk)) Build(t);
                    Interop.Set(t.Uk, "SharedData", shared);              // the English SharedTableData loaded now
                    object op = createOp.Invoke(rm, new[] { t.Uk, null });
                    registerOp.Invoke(db, new[] { op });
                    t.Op = op;
                    if (firstOp == null) firstOp = op;
                    n++;
                }
                catch (Exception e) { Trouble("registering '" + t.Name + "'", e); }
            }
            sessions++;
            Say("Ukrainian asked for ('" + (name ?? "a table by GUID") + "'): " + n + " of " + tables.Count + " tables registered (" + w.ElapsedMilliseconds + " ms; language session " + sessions + ")");
        }

        /// <summary>An English table no longer loaded (it shouldn't: it is held): asked for and held again - served at the next switch.</summary>
        void Again(Table t)
        {
            object op = Interop.Call(db, null, "GetTableAsync", new[] { TableRef(t.Name), source }, ps => ps.Length == 2 && ps[0].ParameterType == tTableRef);
            Hold(op, "the English table '" + t.Name + "'");
            if (Interop.Done(op))
            {
                object r = Interop.Get(op, "Result");
                if (r != null) { t.English = Interop.Cast(r, tStringTable); t.Uk = null; }
            }
            if (said.Add("again:" + t.Name)) Warn("the English table '" + t.Name + "' was unloaded - loaded and held again; its Ukrainian is served from the next switch");
        }

        void Answered(object[] args, object handle)
        {
            bool done = Interop.Done(handle);
            object r = done ? Interop.Get(handle, "Result") : null;
            if (r != null && ours.Contains(Interop.Ptr(r))) return;
            string name = NameOf(args[0]) ?? "(by GUID)";
            if (!stale) staleAt = Plugin.Now;
            stale = true;
            if (said.Add("stale:" + name))
                Warn("the game got a Ukrainian table that is not LocaForge's for '" + name + "' (" + (!done ? "still loading" : r == null ? "empty" : "'" + Interop.Get(r, "name") + "'")
                    + ") - refreshed once the game is free");
        }

        /// <summary>Is this locale (or, null, the selected one) our "uk"?</summary>
        bool IsUk(object locale)
        {
            if (locale == null) locale = Selected();
            return locale != null && Interop.Ptr(locale) == ukPtr;
        }

        /// <summary>A table reference's collection name; null for one by GUID.</summary>
        string NameOf(object tableRef)
        {
            try { return Convert.ToInt32(Interop.Get(tableRef, "ReferenceType")) == 2 ? (string)Interop.Get(tableRef, "TableCollectionName") : null; }
            catch (Exception) { return null; }
        }

        // ---------------------------------------------------------------- the selected language
        void Subscribe()
        {
            try
            {
                MethodInfo add = tLS.GetMethod("add_SelectedLocaleChanged", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static);
                if (add == null) throw new MissingMethodException("LocalizationSettings.add_SelectedLocaleChanged");
                Type action = add.GetParameters()[0].ParameterType;
                ParameterExpression l = Expression.Parameter(tLocale, "l");
                Delegate managed = Expression.Lambda(typeof(Action<>).MakeGenericType(tLocale),
                    Expression.Call(typeof(UlAdapter).GetMethod("OnSelected", BindingFlags.Static | BindingFlags.NonPublic), Expression.Convert(l, typeof(object))), l).Compile();
                object del = typeof(DelegateSupport).GetMethod("ConvertDelegate").MakeGenericMethod(action).Invoke(null, new object[] { managed });
                add.Invoke(null, new[] { del });
                Say("listening to LocalizationSettings.SelectedLocaleChanged (and the selected locale is looked at every frame)");
            }
            catch (Exception e) { Warn("SelectedLocaleChanged can't be listened to (" + Interop.Err(e) + ") - the selected locale is looked at every frame"); }
        }

        static void OnSelected(object l)
        {
            UlAdapter a = live;
            if (a == null) return;
            try { a.Seen(l); }
            catch (Exception e) { a.Trouble("the language change", e); }
        }

        /// <summary>The selected locale, from the event or the poll - each change told to the host once.</summary>
        void Seen(object l)
        {
            if (l == null) return;
            IntPtr p = Interop.Ptr(l);
            if (p == seenPtr) return;
            seenPtr = p;
            string code = Code(l);
            seenCode = code;
            if (quiet || (Plugin.Now < quietUntil && (Plugin.Same(code, Host.Uk) || Plugin.Same(code, SourceCode)))) return;   // our refresh
            Changed(code);
        }

        object Selected()
        {
            object h = Interop.GetStatic(tLS, "SelectedLocaleAsync");
            return Interop.Done(h) ? Interop.Get(h, "Result") : null;
        }

        public override void Tick()
        {
            object l = Selected();
            if (l != null) Seen(l);
            if (!stale) return;
            if (!Plugin.Same(seenCode, Host.Uk)) { stale = false; return; }          // left Ukrainian: the next switch serves ours
            if (refreshes >= 3) { stale = false; Warn("the Ukrainian tables were refreshed 3 times already - not again in this run"); return; }
            if (Plugin.Now - staleAt < 1f || Plugin.Now - refreshedAt < 10f || !Host.CanSwitch("refreshing the Ukrainian tables")) return;
            stale = false;
            refreshes++;
            refreshedAt = Plugin.Now;
            Say("refreshing: the game holds Ukrainian tables that are not LocaForge's - English, then Ukrainian again");
            Host.doing = "refreshing the Ukrainian tables";
            quiet = true;
            try
            {
                Interop.SetStatic(tLS, "SelectedLocale", source);
                Interop.SetStatic(tLS, "SelectedLocale", uk);
            }
            finally { quiet = false; quietUntil = Plugin.Now + 5f; }
            object s = Selected();
            if (s != null) { seenPtr = Interop.Ptr(s); seenCode = Code(s); }
            Say("refreshed - the selected locale is '" + seenCode + "'");
        }

        public override void OnScene()
        {
            if (!registered || !Plugin.Same(seenCode, Host.Uk)) return;
            Say("a scene was loaded while Ukrainian is selected - our tables " + (firstOp != null && Interop.Valid(firstOp) ? "are registered" : "are not registered now (served at the game's next ask)"));
        }

        public override string Current { get { return registered ? Code(Selected()) : null; } }
        public override string SourceCode { get { return source != null ? Code(source) : null; } }
        public override bool Has(string code) { return registered && (Plugin.Same(code, Host.Uk) || Exact(code) != null); }

        public override bool Select(string code)
        {
            if (!registered) return false;
            object l = Plugin.Same(code, Host.Uk) ? uk : Exact(code);
            if (l == null) return false;
            var w = Stopwatch.StartNew();
            Interop.SetStatic(tLS, "SelectedLocale", l);
            Say("LocalizationSettings.SelectedLocale = '" + Code(l) + "' returned after " + w.ElapsedMilliseconds + " ms");
            return true;
        }

        // ---------------------------------------------------------------- helpers
        List<object> LocaleList()
        {
            var r = new List<object>();
            object list = Interop.Get(provider, "Locales");
            int n = Interop.Count(list);
            for (int i = 0; i < n; i++) { object l = Interop.Item(list, i); if (l != null) r.Add(l); }
            return r;
        }

        /// <summary>The locale with exactly this code (GetLocale may answer with a fallback locale instead).</summary>
        object Exact(string code)
        {
            foreach (object l in LocaleList()) if (Plugin.Same(Code(l), code)) return l;
            return null;
        }

        string ListLocales()
        {
            var r = new List<string>();
            foreach (object l in LocaleList()) r.Add(Code(l));
            return r.Count + " (" + Plugin.Join(r, 40) + ")";
        }

        static string Code(object locale)
        {
            if (locale == null) return null;
            return (string)Interop.Get(Interop.Get(locale, "Identifier"), "Code");
        }

        object TableRef(string name) { return Interop.Call(null, tTableRef, "op_Implicit", new object[] { name }, ps => ps[0].ParameterType == typeof(string)); }

        /// <summary>A Unity object still there (UnityEngine.Object's bool operator: a destroyed one is "null").</summary>
        bool Alive(object o)
        {
            if (o == null) return false;
            if (alive == null)
                foreach (MethodInfo m in tUObject.GetMethods(BindingFlags.Public | BindingFlags.Static))
                    if (m.Name == "op_Implicit" && m.ReturnType == typeof(bool) && m.GetParameters().Length == 1) { alive = m; break; }
            return alive == null || (bool)alive.Invoke(null, new[] { o });
        }

        /// <summary>One more reference on an Addressables operation (AsyncOperationHandle.Acquire, else
        /// ResourceManager.Acquire), so what it loaded stays loaded whatever UL releases; null when it can't be had.</summary>
        object Hold(object handle, string what)
        {
            if (handle == null) return null;
            try { return Interop.Call(handle, null, "Acquire", new object[0]); }
            catch (Exception e1)
            {
                try
                {
                    object plain = Interop.Call(null, handle.GetType(), "op_Implicit", new[] { handle });
                    Interop.Call(rm, null, "Acquire", new[] { plain });
                    return handle;
                }
                catch (Exception e2) { Warn(what + " can't be held (" + Interop.Err(e1) + "; " + Interop.Err(e2) + ") - it may be unloaded at a language switch"); return null; }
            }
        }

        /// <summary>hideFlags = DontUnloadUnusedAsset (32): Unity's asset GC doesn't see a reference held only by CoreCLR.</summary>
        static void KeepLoaded(object unityObject)
        {
            PropertyInfo p = unityObject.GetType().GetProperty("hideFlags", BindingFlags.Public | BindingFlags.Instance | BindingFlags.FlattenHierarchy);
            if (p != null) p.SetValue(unityObject, Enum.ToObject(p.PropertyType, 32));
        }
    }

    /// <summary>The game fonts' Ukrainian letter forms (DEF-269): some fonts draw Cyrillic in one language's forms by
    /// default and keep the others' behind OpenType's locl, which TextMesh Pro doesn't apply - Windblown's Sofia Sans draws
    /// Bulgarian forms (\u0434 like g, \u0442 like m). LocaForge reads from the font files which glyph Ukrainian should get
    /// (src/fonts/forms.mjs) into forms.tsv: per face (family + style) the character, its default glyph and the Ukrainian
    /// one. While Ukrainian is selected each loaded TMP_FontAsset of such a face gets its characters pointed at those glyphs
    /// (TryAddGlyphInternal renders one into the atlas - dynamic font assets only), and the texts using it are laid out
    /// again; another language puts the default glyphs back. A game's atlas is often not readable on the CPU (Windblown's:
    /// "Please make the texture readable"), so nothing can be drawn into it: such an atlas is first copied through the GPU
    /// (Blit + ReadPixels) into a readable texture of the same format, put in the font asset's place and in every material
    /// that samples the old one (looked for again at each scan - a scene's materials). A font asset that still can't take
    /// a glyph is said once and not tried again. A character whose glyph isn't the default the file names (another
    /// version of the font) is left as it is - said once. The fonts are looked at again every 5 s while Ukrainian is on (a
    /// scene may load font assets, the game may add characters), and soon after a scene load. Everything by reflection over
    /// the interop Unity.TextMeshPro; a member missing -> said once, the fonts left as they are.</summary>
    internal sealed class GlyphForms
    {
        sealed class Face { public string Family, Style, Lang; public readonly List<uint[]> Forms = new List<uint[]>(); }
        sealed class Moved { public object Asset, Character; public uint From, To; }
        sealed class Back { public object Asset, Donor; }                       // a font without Ukrainian letters -> the face behind it

        readonly List<Face> faces = new List<Face>();
        readonly List<Moved> moved = new List<Moved>();
        readonly List<Back> backs = new List<Back>();
        string backFamily;                                                      // B: the family a font without Ukrainian letters falls back to
        readonly HashSet<string> said = new HashSet<string>(StringComparer.Ordinal);
        readonly HashSet<IntPtr> failed = new HashSet<IntPtr>();               // a font asset that can't take a glyph: left alone
        readonly Dictionary<IntPtr, object> copies = new Dictionary<IntPtr, object>();   // a game atlas -> our readable copy
        bool on, broken, looked;
        float nextScan;
        Type tFontAsset, tText, tResources, tUObject, tMaterial;
        object fontAssetType, textType, materialType;
        int mainTex = -1;
        MethodInfo alive;

        static void Say(string s) { Plugin.Log.LogInfo("LocaForge.Locale: letter forms: " + s); }

        /// <summary>forms.tsv -> the faces; null when there is none (no font needs it) or it can't be read (said).</summary>
        public static GlyphForms Read(string path)
        {
            if (!File.Exists(path)) return null;
            string[] lines;
            try { lines = File.ReadAllText(path, new UTF8Encoding(false)).Split('\n'); }
            catch (Exception e) { Plugin.Log.LogWarning("LocaForge.Locale: " + path + " could not be read (" + e.Message + ") - the fonts as they are"); return null; }
            var g = new GlyphForms();
            int declared = -1;
            bool header = false;
            foreach (string raw in lines)
            {
                string line = raw.EndsWith("\r") ? raw.Substring(0, raw.Length - 1) : raw;
                if (line.Length == 0) continue;
                string[] f = line.Split('\t');
                if (!header)
                {
                    if (f.Length < 2 || f[0] != "LocaForge.Forms" || f[1] != "1") { Plugin.Log.LogWarning("LocaForge.Locale: " + path + " is not a LocaForge forms file (version 1) - the fonts as they are"); return null; }
                    header = true;
                    continue;
                }
                if (f[0] == "count") { if (f.Length < 2 || !int.TryParse(f[1], NumberStyles.None, CultureInfo.InvariantCulture, out declared)) declared = -1; continue; }
                if (f[0] == "B") { if (f.Length >= 2 && f[1].Length > 0) g.backFamily = LocaleData.Unescape(f[1]); continue; }
                if (f[0] != "F") continue;                                          // a newer LocaForge's key
                if (f.Length != 5) { Plugin.Log.LogWarning("LocaForge.Locale: " + path + ": a line is not a font (5 fields) - the fonts as they are"); return null; }
                var face = new Face { Family = LocaleData.Unescape(f[1]), Style = LocaleData.Unescape(f[2]), Lang = LocaleData.Unescape(f[3]) };
                foreach (string x in LocaleData.Unescape(f[4]).Split(','))
                {
                    string[] n = x.Split(':');
                    uint cp, from, to;
                    if (n.Length != 3 || !uint.TryParse(n[0], NumberStyles.None, CultureInfo.InvariantCulture, out cp) || !uint.TryParse(n[1], NumberStyles.None, CultureInfo.InvariantCulture, out from)
                        || !uint.TryParse(n[2], NumberStyles.None, CultureInfo.InvariantCulture, out to)) { Plugin.Log.LogWarning("LocaForge.Locale: " + path + ": a bad form '" + x + "' - the fonts as they are"); return null; }
                    face.Forms.Add(new[] { cp, from, to });
                }
                g.faces.Add(face);
            }
            if (declared != g.faces.Count) { Plugin.Log.LogWarning("LocaForge.Locale: " + path + " is incomplete (" + g.faces.Count + " fonts, " + declared + " expected) - the fonts as they are"); return null; }
            if (g.faces.Count == 0 && g.backFamily == null) return null;
            var names = new List<string>();
            foreach (Face f in g.faces) names.Add(f.Family + " " + f.Style + " (" + f.Forms.Count + ", " + (f.Lang.Length > 0 ? f.Lang : "-") + ")");
            Say("Ukrainian forms for " + (names.Count > 0 ? Plugin.Join(names, 12) : "no font")
                + (g.backFamily != null ? "; a font with no Ukrainian letters takes them from " + g.backFamily + " while Ukrainian is selected" : ""));
            return g;
        }

        /// <summary>A face's glyphs being drawn, a step a frame (DEF-269's freeze: 129 glyphs in one frame stopped the
        /// game for 14 s): the atlas copy first, then one glyph a step, then its characters pointed at them all at once.</summary>
        sealed class Job
        {
            public object Asset; public Face Face; public string Name, Key; public int BaseCount, Next = -1, Frames, LastTick = -1; public bool Fresh;
            public readonly Dictionary<uint, object> Glyphs = new Dictionary<uint, object>();      // a Ukrainian glyph id -> its Glyph
            public readonly Stopwatch Time = new Stopwatch();
        }

        /// <summary>A face drawn once this start: the atlas with its Ukrainian glyphs, the glyphs and the atlas's rectangles -
        /// what a fresh instance of the same font asset (the game loads its fonts again at a language change) takes as it is.</summary>
        sealed class Prepared { public object Atlas, Used, Free, Owner; public int BaseCount, Width, Height; public Dictionary<uint, object> Glyphs; }

        readonly Queue<Job> work = new Queue<Job>();
        readonly Dictionary<IntPtr, object> seen = new Dictionary<IntPtr, object>();             // font assets looked at while Ukrainian is on
        readonly Dictionary<string, Prepared> ready = new Dictionary<string, Prepared>(StringComparer.Ordinal);
        bool retarget;                                                                          // the materials looked at again at the next scan
        int ticks;
        const double BudgetMs = 4;                                                              // a frame's drawing, after its first step

        public void SceneLoaded() { if (on) { nextScan = Plugin.Now + 1f; retarget = true; } }

        /// <summary>Every frame: `uk` = Ukrainian is the selected language now.</summary>
        public void Tick(bool uk)
        {
            if (broken) return;
            try
            {
                if (uk && !on) { on = true; nextScan = 0f; }
                else if (!uk && on) { on = false; work.Clear(); seen.Clear(); Unback(); Restore(); return; }
                if (!on) return;
                if (Plugin.Now >= nextScan) Scan();
                if (work.Count > 0) Work();
            }
            catch (Exception e) { broken = true; Plugin.Log.LogError("LocaForge.Locale: letter forms: " + Interop.Err(e) + " - the fonts are left as they are now"); }
        }

        bool Find()
        {
            if (looked) return tFontAsset != null;
            looked = true;
            tFontAsset = Interop.Type("TMPro.TMP_FontAsset", "Unity.TextMeshPro");
            tText = Interop.Type("TMPro.TMP_Text", "Unity.TextMeshPro");
            tResources = Interop.Type("UnityEngine.Resources", "UnityEngine.CoreModule");
            tUObject = Interop.Type("UnityEngine.Object", "UnityEngine.CoreModule");
            tMaterial = Interop.Type("UnityEngine.Material", "UnityEngine.CoreModule");
            if (tFontAsset == null || tText == null || tResources == null || tUObject == null)
            {
                Plugin.Log.LogWarning("LocaForge.Locale: letter forms: TextMesh Pro's types are not in the interop - the fonts as they are");
                tFontAsset = null; broken = true; return false;
            }
            MethodInfo from = typeof(Il2CppType).GetMethod("From", new[] { typeof(Type) });
            fontAssetType = from.Invoke(null, new object[] { tFontAsset });
            textType = from.Invoke(null, new object[] { tText });
            if (tMaterial != null) materialType = from.Invoke(null, new object[] { tMaterial });
            foreach (MethodInfo m in tUObject.GetMethods(BindingFlags.Public | BindingFlags.Static))
                if (m.Name == "op_Implicit" && m.ReturnType == typeof(bool) && m.GetParameters().Length == 1) { alive = m; break; }
            return true;
        }

        bool Alive(object o) { return o != null && (alive == null || (bool)alive.Invoke(null, new[] { o })); }

        /// <summary>Every 5 s (and soon after a scene load) while Ukrainian is on: each loaded font asset of a face in the file
        /// not looked at yet - a fresh instance of a face drawn before takes that face's atlas (`Reuse`), any other is queued
        /// for drawing (`Work`).</summary>
        void Scan()
        {
            nextScan = Plugin.Now + 5f;
            if (!Find()) return;
            foreach (IntPtr dead in seen.Where(kv => !Alive(kv.Value)).Select(kv => kv.Key).ToList()) seen.Remove(dead);
            // a font whose face behind it is gone (the game loaded that font again) looked at anew; a gone font forgotten
            foreach (Back b in backs.Where(b => Alive(b.Asset) && !Alive(b.Donor)).ToList()) seen.Remove(Interop.Ptr(b.Asset));
            backs.RemoveAll(b => !Alive(b.Asset) || !Alive(b.Donor));
            object all = Interop.Call(null, tResources, "FindObjectsOfTypeAll", new[] { fontAssetType }, ps => ps[0].ParameterType != typeof(Type));
            int n = (int)Interop.Get(all, "Length");
            var touched = new HashSet<IntPtr>();
            for (int i = 0; i < n; i++)
            {
                object fa = Interop.Cast(Interop.Item(all, i), tFontAsset, true);
                IntPtr p = Interop.Ptr(fa);
                if (fa == null || seen.ContainsKey(p) || failed.Contains(p) || !Alive(fa)) continue;
                seen[p] = fa;
                object info = Interop.Get(fa, "faceInfo");
                string family = (string)Interop.Get(info, "familyName"), style = (string)Interop.Get(info, "styleName");
                Face face = faces.Find(f => Plugin.Same(f.Family, family) && Plugin.Same(f.Style, style));
                if (face == null)
                {
                    if (faces.Exists(f => Plugin.Same(f.Family, family)))
                    {
                        if (said.Add("style:" + family + style))
                            Say("'" + Interop.Get(fa, "name") + "' (" + family + " " + style + "): no forms for this style in the file - its letters as they are");
                    }
                    else if (backFamily != null && !Plugin.Same(family, backFamily) && Lacks(fa))
                    {
                        if (Behind(fa, family, style, all, n)) touched.Add(p);
                        else seen.Remove(p);                                        // no face of the family loaded yet: the next scan
                    }
                    continue;
                }
                string name = family + " " + style, key = Interop.Get(fa, "name") + "|" + name;
                Prepared pr;
                if (ready.TryGetValue(key, out pr) && Reuse(fa, face, name, pr)) { touched.Add(p); continue; }
                work.Enqueue(new Job { Asset = fa, Face = face, Name = name, Key = key, BaseCount = Interop.Count(Interop.Get(fa, "glyphTable")) });
            }
            if (retarget && copies.Count > 0) { retarget = false; Retarget(); }
            if (touched.Count > 0) Refresh(touched);
        }

        /// <summary>The queued faces, a step at a time until the frame's budget is spent (at least one step a frame).</summary>
        void Work()
        {
            ticks++;
            var clock = Stopwatch.StartNew();
            int steps = 0;
            while (work.Count > 0)
            {
                if (steps++ > 0 && clock.Elapsed.TotalMilliseconds >= BudgetMs) return;
                Job j = work.Peek();
                if (!Alive(j.Asset)) { work.Dequeue(); continue; }
                if (j.LastTick != ticks) { j.LastTick = ticks; j.Frames++; }
                j.Time.Start();
                try
                {
                    if (j.Next < 0)
                    {
                        // the asset's lookup tables built first (their getters call ReadFontAssetDefinition): an asset no text
                        // has used yet has none, and TryAddGlyphInternal reads its glyph lookup - a NullReferenceException
                        // (seen in the game 2026-12-14, the first glyph of an italic no text had shown)
                        Interop.Get(j.Asset, "characterLookupTable");
                        Interop.Get(j.Asset, "glyphLookupTable");
                        object first = Interop.Item(Interop.Get(j.Asset, "atlasTextures"), 0);
                        j.Fresh = first != null && !(bool)Interop.Get(first, "isReadable");
                        if (!Readable(j.Asset, j.Name)) { failed.Add(Interop.Ptr(j.Asset)); work.Dequeue(); continue; }
                        j.Next = 0;
                    }
                    else if (j.Next < j.Face.Forms.Count) { if (!Draw(j, j.Face.Forms[j.Next++])) { failed.Add(Interop.Ptr(j.Asset)); Finish(j); work.Dequeue(); } }
                    else { Finish(j); work.Dequeue(); }
                }
                catch (Exception e)
                {
                    // one face's failure is that face's: said, the face left as it is, the others drawn
                    failed.Add(Interop.Ptr(j.Asset));
                    work.Dequeue();
                    Plugin.Log.LogWarning("LocaForge.Locale: letter forms: '" + j.Name + "' (step " + (j.Next < 0 ? "the atlas" : "glyph " + j.Next) + "): " + Interop.Err(e)
                        + " - this face's letters as they are");
                }
                finally { j.Time.Stop(); }
            }
        }

        /// <summary>One Ukrainian glyph drawn into the face's atlas (TryAddGlyphInternal). An SDF16 / SDF32 atlas gets it in
        /// SDF8: the same kind of distance field, 16 times less work than SDF32 (about 0.1 s a glyph in Windblown) - the
        /// render mode is put back at once. false = TextMesh Pro refused it (its warning says why).</summary>
        bool Draw(Job j, uint[] x)
        {
            uint cp = x[0], to = x[2];
            if (j.Glyphs.ContainsKey(to)) return true;
            object[] args = { to, null };
            object mode = Interop.Get(j.Asset, "atlasRenderMode");
            int m = Convert.ToInt32(mode);
            bool slower = m == 16422 || m == 32806;                                             // GlyphRenderMode SDF16, SDF32
            if (slower) Interop.Set(j.Asset, "atlasRenderMode", Enum.ToObject(mode.GetType(), 8230));   // SDF8
            object population = Interop.Get(j.Asset, "atlasPopulationMode");
            bool settled = Convert.ToInt32(population) == 0;                                    // Static: made so by Settle
            if (settled) Interop.Set(j.Asset, "atlasPopulationMode", Enum.ToObject(population.GetType(), 1));
            bool ok;
            try { ok = (bool)Interop.Call(j.Asset, null, "TryAddGlyphInternal", args, ps => ps[0].ParameterType == typeof(uint)); }
            finally
            {
                if (slower) Interop.Set(j.Asset, "atlasRenderMode", mode);
                if (settled) Interop.Set(j.Asset, "atlasPopulationMode", population);
            }
            if (ok && args[1] != null) { j.Glyphs[to] = args[1]; return true; }
            Say("'" + j.Name + "': glyph " + to + " (U+" + cp.ToString("X4") + ") could not be added to its atlas (" + (ok ? "no glyph returned" : "TextMesh Pro's warning above says why")
                + ") - the letters drawn so far are used, the rest as they are");
            return false;
        }

        /// <summary>A face's glyphs all drawn: the atlas to the GPU, its characters pointed at them, the result kept for a
        /// fresh instance (`ready`), the materials and the texts using it brought up to date.</summary>
        void Finish(Job j)
        {
            Upload(j.Asset);
            Settle(j.Asset);
            int now = Point(j.Asset, j.Face, j.Name, j.Glyphs);
            object list = Interop.Get(j.Asset, "atlasTextures"), atlas = Interop.Item(list, 0);
            if (j.Fresh && atlas != null && j.Glyphs.Count > 0)
                ready[j.Key] = new Prepared { Atlas = atlas, Owner = j.Asset, BaseCount = j.BaseCount, Width = (int)Interop.Get(atlas, "width"), Height = (int)Interop.Get(atlas, "height"),
                    Glyphs = new Dictionary<uint, object>(j.Glyphs), Used = CopyList(Interop.Get(j.Asset, "usedGlyphRects")), Free = CopyList(Interop.Get(j.Asset, "freeGlyphRects")) };
            Say("'" + Interop.Get(j.Asset, "name") + "' (" + j.Name + "): " + now + " letters in their Ukrainian form (" + j.Glyphs.Count + " glyphs, "
                + (int)j.Time.Elapsed.TotalMilliseconds + " ms over " + j.Frames + " frames)");
            if (copies.Count > 0) Retarget();
            if (now > 0) Refresh(new HashSet<IntPtr> { Interop.Ptr(j.Asset) });
        }

        /// <summary>A fresh instance of a face drawn before this start (the same font asset loaded again, as the game built
        /// it: the same glyph count and atlas size) takes that face's atlas, glyphs and rectangles - nothing drawn. false =
        /// it isn't one (drawn anew).</summary>
        bool Reuse(object fa, Face face, string name, Prepared pr)
        {
            object table = Interop.Get(fa, "glyphTable"), list = Interop.Get(fa, "atlasTextures");
            object tex = list == null || (int)Interop.Get(list, "Length") != 1 ? null : Interop.Item(list, 0);
            if (tex == null || Interop.Count(table) != pr.BaseCount || (bool)Interop.Get(tex, "isReadable") || !Alive(pr.Atlas) || Alive(pr.Owner)
                || (int)Interop.Get(tex, "width") != pr.Width || (int)Interop.Get(tex, "height") != pr.Height) return false;
            copies[Interop.Ptr(tex)] = pr.Atlas;
            Interop.Call(list, null, "set_Item", new object[] { 0, pr.Atlas });
            try { Interop.Set(fa, "m_AtlasTexture", pr.Atlas); } catch (Exception) { }
            object lookup = Interop.Get(fa, "glyphLookupTable");
            foreach (KeyValuePair<uint, object> g in pr.Glyphs)
            {
                if ((bool)Interop.Call(lookup, null, "ContainsKey", new object[] { g.Key })) continue;
                Interop.Call(table, null, "Add", new[] { g.Value });
                Interop.Call(lookup, null, "Add", new object[] { g.Key, g.Value });
            }
            Interop.Set(fa, "usedGlyphRects", CopyList(pr.Used));
            Interop.Set(fa, "freeGlyphRects", CopyList(pr.Free));
            int now = Point(fa, face, name, pr.Glyphs);
            Settle(fa);
            pr.Owner = fa;
            retarget = true;
            Say("'" + Interop.Get(fa, "name") + "' (" + name + ") loaded again: " + now + " letters in their Ukrainian form from the atlas drawn before - nothing drawn");
            return true;
        }

        /// <summary>A face's characters pointed at its Ukrainian glyphs (a character the asset lacks added first, the way TMP
        /// adds one) -> how many now. A character whose glyph isn't the file's default is left as it is - said once.</summary>
        int Point(object fa, Face face, string name, Dictionary<uint, object> glyphs)
        {
            int moved = 0;
            object table = null;
            foreach (uint[] x in face.Forms)
            {
                uint cp = x[0], from = x[1], to = x[2];
                object glyph;
                if (!glyphs.TryGetValue(to, out glyph)) continue;
                if (table == null) table = Interop.Get(fa, "characterLookupTable");
                if (!(bool)Interop.Call(table, null, "ContainsKey", new object[] { cp }))
                {
                    Interop.Call(fa, null, "HasCharacter", new object[] { (char)cp, false, true }, ps => ps[0].ParameterType == typeof(char));
                    table = Interop.Get(fa, "characterLookupTable");
                    if (!(bool)Interop.Call(table, null, "ContainsKey", new object[] { cp })) continue;     // the font has none
                }
                object ch = Interop.Call(table, null, "get_Item", new object[] { cp });
                uint at = (uint)Interop.Get(ch, "glyphIndex");
                if (at == to) continue;
                if (at != from)
                {
                    if (said.Add(name + cp)) Say("'" + name + "': U+" + cp.ToString("X4") + " is glyph " + at + " here, " + from + " in the file read - left as it is (another version of the font?)");
                    continue;
                }
                Interop.Set(ch, "glyph", glyph);
                Interop.Set(ch, "glyphIndex", to);
                this.moved.Add(new Moved { Asset = fa, Character = ch, From = from, To = to });
                moved++;
            }
            return moved;
        }

        /// <summary>The font asset made Static once our glyphs are in: the game's atlas wasn't readable, so TextMesh Pro
        /// never added a character to it at runtime (a missing one came from a fallback font); with our readable copy a
        /// Dynamic asset would start drawing every missing character itself - in SDF32, about 0.1 s each, a stutter at
        /// each new character. Static keeps the game's own behaviour.</summary>
        void Settle(object fa)
        {
            try
            {
                object population = Interop.Get(fa, "atlasPopulationMode");
                if (Convert.ToInt32(population) != 0) Interop.Set(fa, "atlasPopulationMode", Enum.ToObject(population.GetType(), 0));
            }
            catch (Exception e) { if (said.Add("settle")) Say("a font asset could not be made Static (" + Interop.Err(e) + ") - TextMesh Pro may draw missing characters into it itself"); }
        }

        /// <summary>A font asset that can't show Ukrainian and can't draw it itself: Static, or without its font file
        /// (DEF-271: Windblown's menu font, LT Museum, 206 Latin characters) and any of U+0456 U+0454 U+0457 U+0491 (the letters only Ukrainian writes) missing. A dynamic one
        /// with its file draws a missing letter from the file, or falls back, as the game made it.</summary>
        bool Lacks(object fa)
        {
            bool fixedSet = Convert.ToInt32(Interop.Get(fa, "atlasPopulationMode")) == 0 || Interop.Get(fa, "sourceFontFile") == null;
            if (!fixedSet) return false;
            object table = Interop.Get(fa, "characterLookupTable");
            foreach (uint cp in new uint[] { 0x456, 0x454, 0x457, 0x491 })
                if (!(bool)Interop.Call(table, null, "ContainsKey", new object[] { cp })) return true;
            return false;
        }

        /// <summary>The face of the file's family (`B`) nearest in weight and slant put first among the font's fallbacks:
        /// TextMesh Pro takes a letter the font lacks from it before XUnity's (Arial) - the game's own font, with the
        /// Ukrainian forms. false = no face of the family is loaded yet.</summary>
        bool Behind(object fa, string family, string style, object all, int n)
        {
            string name = (string)Interop.Get(fa, "name"), mine = style + " " + name;
            int weight = Weight(mine), best = int.MaxValue;
            bool italic = Italic(mine);
            object donor = null;
            for (int i = 0; i < n; i++)
            {
                object d = Interop.Cast(Interop.Item(all, i), tFontAsset, true);
                if (d == null || !Alive(d)) continue;
                object info = Interop.Get(d, "faceInfo");
                if (!Plugin.Same((string)Interop.Get(info, "familyName"), backFamily)) continue;
                string theirs = Interop.Get(info, "styleName") + " " + Interop.Get(d, "name");
                int score = (Italic(theirs) == italic ? 0 : 1000) + Math.Abs(Weight(theirs) - weight);
                if (score < best) { best = score; donor = d; }
            }
            if (donor == null)
            {
                if (said.Add("nodonor:" + name)) Say("'" + name + "' (" + family + " " + style + ") has no Ukrainian letters, and no face of " + backFamily + " is loaded yet - looked for again");
                return false;
            }
            object list = Interop.Get(fa, "fallbackFontAssetTable");
            if (list == null)
            {
                PropertyInfo pi = fa.GetType().GetProperty("fallbackFontAssetTable", BindingFlags.Public | BindingFlags.Instance | BindingFlags.FlattenHierarchy);
                list = Activator.CreateInstance(pi.PropertyType);
                Interop.Set(fa, "fallbackFontAssetTable", list);
            }
            if (!(bool)Interop.Call(list, null, "Contains", new[] { donor })) Interop.Call(list, null, "Insert", new object[] { 0, donor });
            backs.Add(new Back { Asset = fa, Donor = donor });
            if (said.Add("behind:" + name))
                Say("'" + name + "' (" + family + " " + style + ") has no Ukrainian letters: they come from '" + Interop.Get(donor, "name") + "' while Ukrainian is selected");
            return true;
        }

        static int Weight(string s)
        {
            s = s.ToLowerInvariant();
            if (s.Contains("black") || s.Contains("heavy")) return 900;
            if (s.Contains("extrabold") || s.Contains("ultrabold")) return 800;
            if (s.Contains("semibold") || s.Contains("demibold")) return 600;
            if (s.Contains("bold")) return 700;
            if (s.Contains("medium")) return 500;
            if (s.Contains("extralight") || s.Contains("ultralight") || s.Contains("thin")) return 200;
            if (s.Contains("light")) return 300;
            return 400;
        }

        static bool Italic(string s) { s = s.ToLowerInvariant(); return s.Contains("italic") || s.Contains("oblique"); }

        /// <summary>Another language: each font without Ukrainian letters back to its own fallbacks.</summary>
        void Unback()
        {
            if (backs.Count == 0) return;
            var touched = new HashSet<IntPtr>();
            foreach (Back b in backs)
            {
                try
                {
                    if (!Alive(b.Asset)) continue;
                    object list = Interop.Get(b.Asset, "fallbackFontAssetTable");
                    if (list != null && (bool)Interop.Call(list, null, "Remove", new[] { b.Donor })) touched.Add(Interop.Ptr(b.Asset));
                }
                catch (Exception e) { if (said.Add("unback")) Say("a font's fallback could not be taken out (" + Interop.Err(e) + ")"); }
            }
            backs.Clear();
            Say(touched.Count + " fonts without Ukrainian letters back to their own fallbacks (another language)");
            if (touched.Count > 0) Refresh(touched);
        }

        /// <summary>An interop list copied into a new one of its type (the atlas's rectangles: an instance gets its own).</summary>
        static object CopyList(object list)
        {
            object copy = Activator.CreateInstance(list.GetType());
            int n = Interop.Count(list);
            for (int i = 0; i < n; i++) Interop.Call(copy, null, "Add", new[] { Interop.Item(list, i) });
            return copy;
        }

        /// <summary>The font asset's atlas made readable on the CPU, so TryAddGlyphInternal can draw into it: a game's
        /// texture of a non-readable kind is copied (`ReadableCopy`) and the copy put in its place in the font asset
        /// (`atlasTextures`, `m_AtlasTexture`); its materials follow in `Retarget`. false = it can't be (said).</summary>
        bool Readable(object fa, string name)
        {
            object list = Interop.Get(fa, "atlasTextures");
            int n = list == null ? 0 : (int)Interop.Get(list, "Length");
            if (n == 0) { Say("'" + name + "': no atlas texture - its letters as they are"); return false; }
            if (Interop.Get(fa, "sourceFontFile") == null) { Say("'" + name + "': the game has no font file behind it, so no glyph can be drawn - its letters as they are"); return false; }
            for (int i = 0; i < n; i++)
            {
                object tex = Interop.Item(list, i);
                if (tex == null || (bool)Interop.Get(tex, "isReadable")) continue;
                object copy;
                if (!copies.TryGetValue(Interop.Ptr(tex), out copy))
                {
                    try { copy = ReadableCopy(tex); }
                    catch (Exception e) { Say("'" + name + "': its atlas could not be copied into a readable one (" + Interop.Err(e) + ") - its letters as they are"); return false; }
                    if (copy == null) { Say("'" + name + "': its atlas is of a format this copy doesn't make (" + Interop.Get(tex, "format") + ") - its letters as they are"); return false; }
                    copies[Interop.Ptr(tex)] = copy;
                    Say("'" + name + "': atlas " + (i + 1) + " of " + n + " copied into a readable one (" + Interop.Get(copy, "width") + "x" + Interop.Get(copy, "height")
                        + ", " + Interop.Get(copy, "format") + ") - the game's is not readable, nothing can be drawn into it");
                }
                Interop.Call(list, null, "set_Item", new object[] { i, copy });
                if (i == 0) { try { Interop.Set(fa, "m_AtlasTexture", copy); } catch (Exception) { } }
            }
            return true;
        }

        /// <summary>A non-readable Alpha8 or RGBA32 texture copied through the GPU into a readable one of its format, its
        /// filtering and wrapping kept: Blit into a linear ARGB32 render texture, ReadPixels back, the alpha bytes taken for
        /// Alpha8. null = another format.</summary>
        object ReadableCopy(object tex)
        {
            const string core = "UnityEngine.CoreModule";
            Type tRT = Interop.Type("UnityEngine.RenderTexture", core), tG = Interop.Type("UnityEngine.Graphics", core), tT2 = Interop.Type("UnityEngine.Texture2D", core),
                tRect = Interop.Type("UnityEngine.Rect", core), tRTF = Interop.Type("UnityEngine.RenderTextureFormat", core),
                tRW = Interop.Type("UnityEngine.RenderTextureReadWrite", core), tTF = Interop.Type("UnityEngine.TextureFormat", core);
            int format = Convert.ToInt32(Interop.Get(tex, "format"));           // TextureFormat: Alpha8 = 1, RGBA32 = 4
            if (format != 1 && format != 4) return null;
            int w = (int)Interop.Get(tex, "width"), h = (int)Interop.Get(tex, "height");
            ConstructorInfo make = tT2.GetConstructor(new[] { typeof(int), typeof(int), tTF, typeof(bool), typeof(bool) });
            object rt = Interop.Call(null, tRT, "GetTemporary", new object[] { w, h, 0, Enum.ToObject(tRTF, 0), Enum.ToObject(tRW, 1) });   // ARGB32, linear
            object before = Interop.GetStatic(tRT, "active"), rgba = null;
            try
            {
                Interop.Call(null, tG, "Blit", new object[] { tex, rt }, ps => ps[1].ParameterType == tRT);
                Interop.SetStatic(tRT, "active", rt);
                rgba = make.Invoke(new object[] { w, h, Enum.ToObject(tTF, 4), false, true });
                Interop.Call(rgba, null, "ReadPixels", new object[] { Activator.CreateInstance(tRect, 0f, 0f, (float)w, (float)h), 0, 0 });
            }
            finally
            {
                Interop.SetStatic(tRT, "active", before);
                Interop.Call(null, tRT, "ReleaseTemporary", new object[] { rt });
            }
            object copy = rgba;
            if (format == 1)
            {
                var raw = (Il2CppStructArray<byte>)Interop.Call(rgba, null, "GetRawTextureData", new object[0]);
                var bytes = new byte[raw.Length];
                if (bytes.Length < w * h * 4) throw new InvalidOperationException("the read-back has " + bytes.Length + " bytes, not " + (w * h * 4));
                raw.CopyTo(bytes, 0);
                var alpha = new byte[w * h];
                for (int i = 0; i < alpha.Length; i++) alpha[i] = bytes[i * 4 + 3];
                copy = make.Invoke(new object[] { w, h, Enum.ToObject(tTF, 1), false, true });
                GCHandle pin = GCHandle.Alloc(alpha, GCHandleType.Pinned);
                try { Interop.Call(copy, null, "LoadRawTextureData", new object[] { pin.AddrOfPinnedObject(), alpha.Length }, ps => ps[0].ParameterType == typeof(IntPtr)); }
                finally { pin.Free(); }
                Interop.Call(null, tUObject, "Destroy", new object[] { rgba });
            }
            Interop.Call(copy, null, "Apply", new object[] { false, false });       // to the GPU, still readable
            Interop.Set(copy, "name", Interop.Get(tex, "name") + " (LocaForge, readable)");
            try { Interop.Set(copy, "filterMode", Interop.Get(tex, "filterMode")); Interop.Set(copy, "wrapMode", Interop.Get(tex, "wrapMode")); } catch (Exception) { }
            PropertyInfo hide = copy.GetType().GetProperty("hideFlags", BindingFlags.Public | BindingFlags.Instance | BindingFlags.FlattenHierarchy);
            if (hide != null) hide.SetValue(copy, Enum.ToObject(hide.PropertyType, 32));   // DontUnloadUnusedAsset: only our reference keeps it
            return copy;
        }

        /// <summary>Every loaded material that samples a game atlas we copied gets the copy instead (the font asset's own,
        /// its presets', TMP's instances and fallback copies; a scene's later ones at the next scan) -> how many now.</summary>
        void Retarget()
        {
            if (materialType == null) return;
            if (mainTex < 0) mainTex = (int)Interop.Call(null, Interop.Type("UnityEngine.Shader", "UnityEngine.CoreModule"), "PropertyToID", new object[] { "_MainTex" }, ps => ps[0].ParameterType == typeof(string));
            object all = Interop.Call(null, tResources, "FindObjectsOfTypeAll", new[] { materialType }, ps => ps[0].ParameterType != typeof(Type));
            int n = (int)Interop.Get(all, "Length"), done = 0;
            for (int i = 0; i < n; i++)
            {
                object m = Interop.Cast(Interop.Item(all, i), tMaterial, true);
                if (m == null || !(bool)Interop.Call(m, null, "HasProperty", new object[] { mainTex }, ps => ps[0].ParameterType == typeof(int))) continue;
                object tex = Interop.Call(m, null, "GetTexture", new object[] { mainTex }, ps => ps[0].ParameterType == typeof(int));
                object copy;
                if (tex == null || !copies.TryGetValue(Interop.Ptr(tex), out copy)) continue;
                Interop.Call(m, null, "SetTexture", new object[] { mainTex, copy }, ps => ps[0].ParameterType == typeof(int));
                done++;
            }
            if (done > 0) Say(done + " materials now sample the readable atlases");
        }

        /// <summary>The atlas pixels the new glyphs were drawn into, to the GPU now (TMP queues them for later).</summary>
        void Upload(object fa)
        {
            try { Interop.Call(null, tFontAsset, "UpdateAtlasTexturesInQueue", new object[0]); return; }
            catch (Exception) { }
            try { object tex = Interop.Get(fa, "atlasTexture"); if (tex != null) Interop.Call(tex, null, "Apply", new object[0]); }
            catch (Exception e) { if (said.Add("upload")) Say("the atlas could not be uploaded (" + Interop.Err(e) + ")"); }
        }

        /// <summary>Another language: every moved character back to its default glyph.</summary>
        void Restore()
        {
            if (moved.Count == 0) return;
            var touched = new HashSet<IntPtr>();
            int n = 0;
            foreach (Moved m in moved)
            {
                try
                {
                    if (!Alive(m.Asset)) continue;
                    if ((uint)Interop.Get(m.Character, "glyphIndex") != m.To) continue;          // TMP changed it since
                    object glyphs = Interop.Get(m.Asset, "glyphLookupTable");
                    if (!(bool)Interop.Call(glyphs, null, "ContainsKey", new object[] { m.From })) continue;
                    Interop.Set(m.Character, "glyph", Interop.Call(glyphs, null, "get_Item", new object[] { m.From }));
                    Interop.Set(m.Character, "glyphIndex", m.From);
                    touched.Add(Interop.Ptr(m.Asset));
                    n++;
                }
                catch (Exception e) { if (said.Add("restore")) Say("a letter could not be put back (" + Interop.Err(e) + ")"); }
            }
            moved.Clear();
            Say(n + " letters back in the fonts' own forms (another language)");
            if (touched.Count > 0) Refresh(touched);
        }

        /// <summary>The texts using a changed font asset laid out again (an inactive one when it shows).</summary>
        void Refresh(HashSet<IntPtr> assets)
        {
            foreach (Back b in backs) if (assets.Contains(Interop.Ptr(b.Donor))) assets.Add(Interop.Ptr(b.Asset));
            object texts = null;
            try
            {
                Type inactive = Interop.Type("UnityEngine.FindObjectsInactive", "UnityEngine.CoreModule"), sort = Interop.Type("UnityEngine.FindObjectsSortMode", "UnityEngine.CoreModule");
                if (inactive != null && sort != null)
                    texts = Interop.Call(null, tUObject, "FindObjectsByType", new[] { textType, Enum.ToObject(inactive, 1), Enum.ToObject(sort, 0) }, ps => ps[0].ParameterType != typeof(Type));
            }
            catch (Exception) { }
            if (texts == null) texts = Interop.Call(null, tUObject, "FindObjectsOfType", new[] { textType, (object)true }, ps => ps[0].ParameterType != typeof(Type));
            int n = (int)Interop.Get(texts, "Length"), done = 0;
            for (int i = 0; i < n; i++)
            {
                object t = Interop.Cast(Interop.Item(texts, i), tText, true);
                if (t == null) continue;
                object font = Interop.Get(t, "font");
                if (font == null || !assets.Contains(Interop.Ptr(font))) continue;
                try { Interop.Call(t, null, "ForceMeshUpdate", new object[] { false, false }); done++; }
                catch (Exception e) { if (said.Add("refresh")) Say("a text could not be laid out again (" + Interop.Err(e) + ")"); }
            }
            Say(done + " texts laid out again");
        }
    }

    /// <summary>The keyboard and the mouse, read by reflection: Unity's legacy UnityEngine.Input first, the Input
    /// System's Keyboard.current / Mouse.current when the legacy one is missing or throws (a Unity 6 game set to the new
    /// Input System only: every legacy call throws InvalidOperationException). Neither works -> said once and never
    /// read again: the hotkey is off, and every language change inside the restore window counts as the game's.</summary>
    internal static class GameInput
    {
        static int mode;                       // 0 not tried yet, 1 UnityEngine.Input, 2 the Input System, -1 neither
        static Type keyCode, key;
        static MethodInfo getKeyDown, getKey, getMouseDown, kbItem;
        static PropertyInfo anyKeyDown, kbCurrent, kbAnyKey, mouseCurrent, mouseLeft, mouseRight, pressedNow, held;
        static readonly Dictionary<string, object> codes = new Dictionary<string, object>(StringComparer.Ordinal);

        /// <summary>What went down this frame: "a click" (the left or right mouse button), "a gamepad button" (the Input
        /// System's Gamepad.current, read apart - the legacy Input's anyKeyDown counts a joystick's buttons as keys), "a
        /// key", or null.</summary>
        public static string AnyPressed()
        {
            string k = KeyOrClick();
            return PadPressed() && k != "a click" ? "a gamepad button" : k;
        }

        // the Input System's gamepad, read apart from the keys: a failure here turns only the pad off (said once)
        static int padMode;                    // 0 not tried yet, 1 read, -1 off
        static PropertyInfo padCurrent, padPressed;
        static readonly List<PropertyInfo[]> padButtons = new List<PropertyInfo[]>();
        static readonly string[] PadNames = { "buttonSouth", "buttonEast", "buttonWest", "buttonNorth", "startButton", "selectButton",
            "leftShoulder", "rightShoulder", "leftTrigger", "rightTrigger", "leftStickButton", "rightStickButton",
            "dpad.up", "dpad.down", "dpad.left", "dpad.right" };

        static bool PadPressed()
        {
            if (padMode == 0) PadInit();
            if (padMode < 0) return false;
            try
            {
                object pad = padCurrent.GetValue(null);
                if (pad == null) return false;                       // no gamepad connected
                foreach (PropertyInfo[] path in padButtons)
                {
                    object c = pad;
                    foreach (PropertyInfo p in path) c = c == null ? null : p.GetValue(c);
                    if (c != null && (bool)padPressed.GetValue(c)) return true;
                }
            }
            catch (Exception e) { padMode = -1; Plugin.Log.LogInfo("LocaForge.Locale: a gamepad can't be read (" + Interop.Err(e) + ") - keys and clicks only"); }
            return false;
        }

        static void PadInit()
        {
            padMode = -1;
            try
            {
                const string asm = "Unity.InputSystem";
                Type pad = Interop.Type("UnityEngine.InputSystem.Gamepad", asm), button = Interop.Type("UnityEngine.InputSystem.Controls.ButtonControl", asm);
                if (pad == null || button == null) return;          // no Input System: keys and clicks only
                const BindingFlags st = BindingFlags.Public | BindingFlags.Static, inst = BindingFlags.Public | BindingFlags.Instance;
                padCurrent = pad.GetProperty("current", st);
                padPressed = button.GetProperty("wasPressedThisFrame", inst);
                foreach (string n in PadNames)
                {
                    string[] parts = n.Split('.');
                    var path = new PropertyInfo[parts.Length];
                    Type t = pad;
                    for (int i = 0; i < parts.Length && t != null; i++) { path[i] = t.GetProperty(parts[i], inst); t = path[i] == null ? null : path[i].PropertyType; }
                    if (t != null && button.IsAssignableFrom(t)) padButtons.Add(path);
                }
                if (padCurrent == null || padPressed == null || padButtons.Count == 0) return;
                padMode = 1;
                Plugin.Log.LogInfo("LocaForge.Locale: gamepad buttons read through the Input System (Gamepad.current, " + padButtons.Count + " buttons)");
            }
            catch (Exception) { padMode = -1; }
        }

        /// <summary>"a click", "a key" or null (the legacy anyKeyDown counts the mouse buttons too: the click first).</summary>
        static string KeyOrClick()
        {
            if (!Ready()) return null;
            try
            {
                if (mode == 1)
                {
                    if ((bool)getMouseDown.Invoke(null, new object[] { 0 }) || (bool)getMouseDown.Invoke(null, new object[] { 1 })) return "a click";
                    return (bool)anyKeyDown.GetValue(null) ? "a key" : null;
                }
                object kb = kbCurrent.GetValue(null), mouse = mouseCurrent == null ? null : mouseCurrent.GetValue(null);
                if (mouse != null && (Pressed(mouseLeft.GetValue(mouse)) || Pressed(mouseRight.GetValue(mouse)))) return "a click";
                return kb != null && Pressed(kbAnyKey.GetValue(kb)) ? "a key" : null;
            }
            catch (Exception e) { Fail(e); return null; }
        }

        /// <summary>The key (a Unity KeyCode name: "L", "LeftAlt") went down this frame.</summary>
        public static bool Down(string name) { return Key(name, true); }

        /// <summary>The key is held.</summary>
        public static bool Held(string name) { return Key(name, false); }

        static bool Pressed(object button) { return button != null && (bool)pressedNow.GetValue(button); }

        static bool Key(string name, bool down)
        {
            if (!Ready()) return false;
            try
            {
                object code = Code(name);
                if (code == null) return false;                       // a key this input system doesn't have
                if (mode == 1) return (bool)(down ? getKeyDown : getKey).Invoke(null, new[] { code });
                object kb = kbCurrent.GetValue(null);
                if (kb == null) return false;                         // no keyboard (yet)
                object control = kbItem.Invoke(kb, new[] { code });
                return control != null && (bool)(down ? pressedNow : held).GetValue(control);
            }
            catch (Exception e) { Fail(e); return false; }
        }

        static object Code(string name)
        {
            object v;
            if (codes.TryGetValue(name, out v)) return v;
            v = null;
            try { v = Enum.Parse(mode == 1 ? keyCode : key, mode == 1 ? name : InputSystemName(name), true); } catch (Exception) { }
            codes[name] = v;
            return v;
        }

        /// <summary>A KeyCode name as the Input System's Key enum names it - most are the same ("L", "LeftAlt", "F1").</summary>
        static string InputSystemName(string n)
        {
            if (n.Length == 6 && n.StartsWith("Alpha", StringComparison.Ordinal)) return "Digit" + n[5];
            if (n.StartsWith("Keypad", StringComparison.Ordinal)) return "Numpad" + n.Substring(6);
            switch (n)
            {
                case "LeftControl": return "LeftCtrl";
                case "RightControl": return "RightCtrl";
                case "LeftWindows": case "LeftCommand": case "LeftApple": return "LeftMeta";
                case "RightWindows": case "RightCommand": case "RightApple": return "RightMeta";
                case "Return": return "Enter";
                case "BackQuote": return "Backquote";
                default: return n;
            }
        }

        static bool Ready()
        {
            if (mode == 0 && !Legacy() && !InputSystem()) Neither("neither UnityEngine.Input nor the Input System is in BepInEx's interop assemblies");
            return mode > 0;
        }

        static bool Legacy()
        {
            Type input = Interop.Type("UnityEngine.Input", "UnityEngine.InputLegacyModule");
            keyCode = Interop.Type("UnityEngine.KeyCode", "UnityEngine.CoreModule");
            if (input == null || keyCode == null) return false;
            const BindingFlags st = BindingFlags.Public | BindingFlags.Static;
            getKeyDown = input.GetMethod("GetKeyDown", st, null, new[] { keyCode }, null);
            getKey = input.GetMethod("GetKey", st, null, new[] { keyCode }, null);
            getMouseDown = input.GetMethod("GetMouseButtonDown", st, null, new[] { typeof(int) }, null);
            anyKeyDown = input.GetProperty("anyKeyDown", st);
            if (getKeyDown == null || getKey == null || getMouseDown == null || anyKeyDown == null) return false;
            mode = 1; codes.Clear();
            Plugin.Log.LogInfo("LocaForge.Locale: keys read through UnityEngine.Input");
            return true;
        }

        static bool InputSystem()
        {
            const string asm = "Unity.InputSystem";
            Type kb = Interop.Type("UnityEngine.InputSystem.Keyboard", asm), mouse = Interop.Type("UnityEngine.InputSystem.Mouse", asm);
            Type button = Interop.Type("UnityEngine.InputSystem.Controls.ButtonControl", asm);
            key = Interop.Type("UnityEngine.InputSystem.Key", asm);
            if (kb == null || button == null || key == null) return false;
            const BindingFlags st = BindingFlags.Public | BindingFlags.Static, inst = BindingFlags.Public | BindingFlags.Instance;
            kbCurrent = kb.GetProperty("current", st);
            kbItem = kb.GetMethod("get_Item", inst, null, new[] { key }, null);
            kbAnyKey = kb.GetProperty("anyKey", inst);
            pressedNow = button.GetProperty("wasPressedThisFrame", inst);
            held = button.GetProperty("isPressed", inst);
            if (kbCurrent == null || kbItem == null || kbAnyKey == null || pressedNow == null || held == null) return false;
            if (mouse != null) { mouseCurrent = mouse.GetProperty("current", st); mouseLeft = mouse.GetProperty("leftButton", inst); mouseRight = mouse.GetProperty("rightButton", inst); }
            if (mouseLeft == null || mouseRight == null) mouseCurrent = null;   // the keys alone
            mode = 2; codes.Clear();
            Plugin.Log.LogInfo("LocaForge.Locale: keys read through the Input System (Keyboard.current)");
            return true;
        }

        static void Fail(Exception e)
        {
            if (mode == 1)
            {
                Plugin.Log.LogInfo("LocaForge.Locale: UnityEngine.Input can't be read (" + Interop.Err(e) + ") - trying the Input System");
                mode = -1;
                if (!InputSystem()) Neither("the Input System isn't there either");
                return;
            }
            Neither("the Input System can't be read (" + Interop.Err(e) + ")");
        }

        static void Neither(string why)
        {
            mode = -1;
            Plugin.Log.LogWarning("LocaForge.Locale: no keyboard or mouse can be read - " + why + "; the hotkey is off, and a language change inside the restore window counts as the game's");
        }
    }

    /// <summary>The hotkey, written as BepInEx 5's KeyboardShortcut writes it - "L + LeftAlt": the key, then its
    /// modifiers, Unity KeyCode names (the Mono plugin's setting reads the same). Down the frame its key goes down while
    /// every modifier is held and no other modifier is, as KeyboardShortcut does: AltGr (Ctrl + the right Alt on
    /// Windows) + L is not left Alt + L.</summary>
    internal sealed class Hotkey
    {
        static readonly string[] Modifiers = { "LeftControl", "RightControl", "LeftShift", "RightShift", "LeftAlt", "RightAlt", "LeftWindows", "RightWindows" };
        readonly string main;
        readonly string[] mods;

        Hotkey(string main, string[] mods) { this.main = main; this.mods = mods; }

        public static Hotkey Parse(string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            var keys = new List<string>();
            foreach (string part in text.Split('+'))
            {
                string k = part.Trim();
                if (k.Length == 0) continue;
                foreach (char c in k) if (!char.IsLetterOrDigit(c)) return null;
                keys.Add(k);
            }
            if (keys.Count == 0 || keys[0] == "None") return null;
            return new Hotkey(keys[0], keys.GetRange(1, keys.Count - 1).ToArray());
        }

        public bool IsDown()
        {
            if (!GameInput.Down(main)) return false;
            foreach (string m in mods) if (!GameInput.Held(m)) return false;
            foreach (string m in Modifiers) if (m != main && Array.IndexOf(mods, m) < 0 && GameInput.Held(m)) return false;
            return true;
        }

        public override string ToString() { return mods.Length == 0 ? main : main + " + " + string.Join(" + ", mods); }
    }

    /// <summary>The scenes, polled once a frame through the interop SceneManager: a scene still loading (it is in the
    /// scene list with isLoaded false from the moment the game asks for it - Plugin.CanSwitch waits for it), and a scene
    /// that finished loading since the last frame (the Mono plugin's sceneLoaded event, polled: no delegate to convert).
    /// Can't be read -> said once, and no scene counts as loading (the Mono plugin's rule).</summary>
    internal static class Scenes
    {
        /// <summary>The name of a scene still loading (or unloading) this frame; null: none.</summary>
        public static string Loading;
        static bool looked, broken, first = true;
        static PropertyInfo count, isLoaded, name, handle;
        static MethodInfo at;
        static HashSet<int> loaded = new HashSet<int>(), seen = new HashSet<int>();

        /// <returns>true when a scene finished loading since the last poll</returns>
        public static bool Poll()
        {
            Loading = null;
            if (broken) return false;
            try
            {
                if (!looked) Find();
                int n = (int)count.GetValue(null);
                bool fresh = false;
                seen.Clear();
                for (int i = 0; i < n; i++)
                {
                    object s = at.Invoke(null, new object[] { i });
                    string nm = (string)name.GetValue(s);
                    if (!(bool)isLoaded.GetValue(s)) { if (Loading == null) Loading = string.IsNullOrEmpty(nm) ? "#" + i : nm; continue; }
                    int id = handle != null ? (int)handle.GetValue(s) : (nm ?? "").GetHashCode();
                    seen.Add(id);
                    if (!loaded.Contains(id)) fresh = true;
                }
                HashSet<int> t = loaded; loaded = seen; seen = t;
                if (first) { first = false; return false; }          // the scenes there at the start: the window is open already
                return fresh;
            }
            catch (Exception e)
            {
                broken = true;
                Loading = null;
                Plugin.Log.LogWarning("LocaForge.Locale: the scenes can't be read (" + Interop.Err(e) + ") - a switch no longer waits for a scene load");
                return false;
            }
        }

        static void Find()
        {
            looked = true;
            const string core = "UnityEngine.CoreModule";
            Type sm = Interop.Type("UnityEngine.SceneManagement.SceneManager", core), scene = Interop.Type("UnityEngine.SceneManagement.Scene", core);
            if (sm == null || scene == null) throw new TypeLoadException("SceneManager / Scene are not in BepInEx's interop assemblies");
            count = sm.GetProperty("sceneCount", BindingFlags.Public | BindingFlags.Static);
            at = sm.GetMethod("GetSceneAt", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(int) }, null);
            isLoaded = scene.GetProperty("isLoaded");
            name = scene.GetProperty("name");
            handle = scene.GetProperty("handle");                             // else the name tells the scenes apart
            // Unity 6.3: Scene.handle is a SceneHandle struct, not an int - the cast threw on the first poll and switched the
            // guard off for good (DEF-17, 2026-12-04). The name tells the scenes apart there.
            if (handle != null && handle.PropertyType != typeof(int)) handle = null;
            if (count == null || at == null || isLoaded == null || name == null) throw new MissingMemberException("SceneManager.sceneCount / GetSceneAt, Scene.isLoaded / name");
        }
    }

    /// <summary>Reflection over BepInEx's interop assemblies (Il2CppInterop's managed wrappers of the game's IL2CPP types).</summary>
    internal static class Interop
    {
        static readonly Dictionary<string, Type> types = new Dictionary<string, Type>(StringComparer.Ordinal);

        /// <summary>An interop type by its full name - also with Il2CppInterop's "Il2Cpp" namespace prefix: the loaded
        /// assemblies first, then `assembly` loaded by its name (BepInEx resolves it in BepInEx/interop). null: not there.</summary>
        public static Type Type(string fullName, string assembly)
        {
            Type t;
            if (types.TryGetValue(fullName, out t)) return t;
            t = Loaded(fullName) ?? Loaded("Il2Cpp" + fullName);
            if (t == null && assembly != null)
            {
                try { Assembly a = Assembly.Load(new AssemblyName(assembly)); t = a.GetType(fullName, false) ?? a.GetType("Il2Cpp" + fullName, false); }
                catch (Exception) { }
            }
            types[fullName] = t;
            return t;
        }

        static Type Loaded(string fullName)
        {
            foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
            {
                if (a.IsDynamic) continue;
                Type t = null;
                try { t = a.GetType(fullName, false); } catch (Exception) { }
                if (t != null) return t;
            }
            return null;
        }

        // -- reflection over interop objects (the adapters') --------------------------------------------------------
        static readonly Dictionary<string, MethodInfo[]> methods = new Dictionary<string, MethodInfo[]>(StringComparer.Ordinal);

        /// <summary>A method of `t` (else the target's type) by its name and argument count: the first overload whose
        /// parameters take the arguments (null: any reference type) and that `pick` allows.</summary>
        public static object Call(object target, Type t, string name, object[] args, Func<ParameterInfo[], bool> pick = null)
        {
            Type type = t ?? target.GetType();
            string key = type.AssemblyQualifiedName + "|" + name + "|" + args.Length + (target == null ? "|s" : "|i");
            MethodInfo[] ms;
            if (!methods.TryGetValue(key, out ms))
            {
                var l = new List<MethodInfo>();
                BindingFlags f = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.FlattenHierarchy | (target == null ? BindingFlags.Static : BindingFlags.Instance);
                foreach (MethodInfo m in type.GetMethods(f)) if (m.Name == name && !m.IsGenericMethodDefinition && m.GetParameters().Length == args.Length) l.Add(m);
                ms = l.ToArray();
                methods[key] = ms;
            }
            foreach (MethodInfo m in ms)
            {
                ParameterInfo[] ps = m.GetParameters();
                if (pick != null && !pick(ps)) continue;
                bool ok = true;
                for (int i = 0; i < ps.Length && ok; i++) ok = args[i] == null ? !ps[i].ParameterType.IsValueType : ps[i].ParameterType.IsInstanceOfType(args[i]);
                if (ok) return m.Invoke(target, args);
            }
            throw new MissingMethodException(type.FullName + "." + name + " (" + args.Length + " arguments)");
        }

        const BindingFlags Inst = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.FlattenHierarchy;
        const BindingFlags Stat = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.FlattenHierarchy;

        public static object Get(object target, string name) { return Read(target, target.GetType(), name, Inst); }
        public static object GetStatic(Type t, string name) { return Read(null, t, name, Stat); }
        public static void Set(object target, string name, object v) { Write(target, target.GetType(), name, v, Inst); }
        public static void SetStatic(Type t, string name, object v) { Write(null, t, name, v, Stat); }

        static object Read(object target, Type t, string name, BindingFlags f)
        {
            PropertyInfo p = t.GetProperty(name, f);
            if (p != null) return p.GetValue(target);
            FieldInfo fi = t.GetField(name, f);
            if (fi != null) return fi.GetValue(target);
            throw new MissingMemberException(t.FullName + "." + name);
        }

        static void Write(object target, Type t, string name, object v, BindingFlags f)
        {
            PropertyInfo p = t.GetProperty(name, f);
            if (p == null || !p.CanWrite) throw new MissingMemberException(t.FullName + "." + name + " (set)");
            p.SetValue(target, v);
        }

        /// <summary>An interop object as another interop type (Il2CppObjectBase.Cast / TryCast); tryOnly: null when it isn't one.</summary>
        public static object Cast(object o, Type to, bool tryOnly = false)
        {
            if (o == null) return null;
            if (to.IsInstanceOfType(o)) return o;
            return typeof(Il2CppObjectBase).GetMethod(tryOnly ? "TryCast" : "Cast").MakeGenericMethod(to).Invoke(o, null);
        }

        public static IntPtr Ptr(object o) { Il2CppObjectBase b = o as Il2CppObjectBase; return b != null ? b.Pointer : IntPtr.Zero; }
        public static int Count(object list) { return (int)Get(list, "Count"); }
        public static object Item(object list, int i) { return Call(list, null, "get_Item", new object[] { i }); }

        /// <summary>An Addressables operation handle: valid (its operation not released), and done.</summary>
        public static bool Valid(object handle)
        {
            try { return handle != null && (bool)Call(handle, null, "IsValid", new object[0]); } catch (Exception) { return false; }
        }

        public static bool Done(object handle) { return Valid(handle) && (bool)Get(handle, "IsDone"); }

        public static string Status(object handle)
        {
            try { return Valid(handle) ? Convert.ToString(Get(handle, "Status")) : "released"; } catch (Exception e) { return Err(e); }
        }

        /// <summary>Unity's Time.frameCount (the log's "running" line); -1 when it can't be read.</summary>
        public static int FrameCount()
        {
            try { return (int)Type("UnityEngine.Time", "UnityEngine.CoreModule").GetProperty("frameCount", BindingFlags.Public | BindingFlags.Static).GetValue(null); }
            catch (Exception) { return -1; }
        }

        /// <summary>An exception's own type and message - a reflection call's TargetInvocationException unwrapped.</summary>
        public static string Err(Exception e)
        {
            while (e is TargetInvocationException && e.InnerException != null) e = e.InnerException;
            return e.GetType().Name + ": " + e.Message;
        }
    }
}
