// LocaForge.Locale - a BepInEx 5 plugin: the game's own language menu gets a separate Ukrainian ("uk") next to its
// other languages, while English stays English (roadmap U3). LocaForge compiles it on the user's PC with the .NET
// Framework csc (C# 5) against the game's own Managed DLLs and the BepInEx it installs (src/install/locale.mjs);
// nothing of the game is in this source or in LocaForge - the compiled DLL is only this code.
//
// Copyright (C) 2026 the LocaForge authors
// SPDX-License-Identifier: GPL-3.0-or-later
// (an open question for the author - the plugin links against the game's DLLs at runtime and will ship in player
// packages: .agent/context/deferred-work.md -> "The separate locale's licence")
//
// One source; the localization systems are chosen at compile time by what the game has (/define:):
//   LF_UL  Unity Localization: "uk" is added to the game's available locales; its tables come from an Addressables
//          locator + provider of our own - each one a copy of the game's English table with our translations in it
//          (an entry we have no translation for keeps its English: never an empty string)
//   LF_I2 / LF_I2_OLD  I2 Localization (LanguageSourceData, I2 2.8+ / the MonoBehaviour LanguageSource of older I2 -
//          GRIS): "Ukrainian" (code "uk") added to every source that has English, each term's Ukrainian = ours or its
//          English
//   LF_DS  Pixel Crushers Dialogue System: Ukrainian fields next to the database's own localized fields, and a
//          Ukrainian language in every Text Table (+ the menu's "Language_<name>" label)
//   LF_TC  Team Cherry's own localization (Hollow Knight: Silksong, TeamCherry.Localization.dll): the game's language
//          code UK made available, its sheets served as XML the game parses as its own (the English sheet with our
//          lines in it), UK in the language menu; the game saves English while Ukrainian is selected; the Ukrainian
//          letters its fonts lack (TcFonts); a Ukrainian text too wide for the screen gets a smaller font (TcFit)
// The core (any system): our data file (locale.tsv, written by LocaForge: the translated lines by the game's own keys),
// the player's choice remembered (state.txt), the game's own restore of its saved language answered (the restore window
// after the start and each scene load, and the start rule - StartRule - once per start), the hotkey, and
// XUnity.AutoTranslator's overlay on only while Ukrainian is selected.
// Everything it does is logged to BepInEx/LogOutput.log as "LocaForge.Locale: ...".
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using BepInEx;
using BepInEx.Configuration;
using BepInEx.Logging;
using UnityEngine;
using UnityEngine.SceneManagement;
#if LF_UL
using UnityEngine.AddressableAssets;
using UnityEngine.AddressableAssets.ResourceLocators;
using UnityEngine.Localization;
using UnityEngine.Localization.Settings;
using UnityEngine.Localization.Tables;
using UnityEngine.ResourceManagement.AsyncOperations;
using UnityEngine.ResourceManagement.ResourceLocations;
using UnityEngine.ResourceManagement.ResourceProviders;
#endif
#if LF_I2
using I2Src = I2.Loc.LanguageSourceData;
#elif LF_I2_OLD
using I2Src = I2.Loc.LanguageSource;
#endif
#if LF_I2 || LF_I2_OLD
using I2LM = I2.Loc.LocalizationManager;                 // aliased: a game may have a LocalizationManager of its own
using I2Lang = I2.Loc.LanguageData;
using I2Term = I2.Loc.TermData;
#endif
#if LF_DS
using DS = PixelCrushers.DialogueSystem;
using PcTextTable = PixelCrushers.TextTable;
#endif
#if LF_TC
using System.Collections;
using System.Text.RegularExpressions;
using TcLang = TeamCherry.Localization.Language;
using TcCode = TeamCherry.Localization.LanguageCode;
using TcSettings = TeamCherry.Localization.LocalizationProjectSettingsBase;
using TmpFont = TMProOld.TMP_FontAsset;
using TmpGlyph = TMProOld.TMP_Glyph;
using TmpFace = TMProOld.FaceInfo;
using TmpKerning = TMProOld.KerningTable;
using TmpText = TMProOld.TMP_Text;
#endif

namespace LocaForge.LocalePlugin
{
    [BepInPlugin(Plugin.Id, "LocaForge Ukrainian locale", Plugin.Version)]
    [BepInDependency("gravydevsupreme.xunity.autotranslator", BepInDependency.DependencyFlags.SoftDependency)]
    public class Plugin : BaseUnityPlugin
    {
        public const string Id = "locaforge.locale";
        public const string Version = "1.0.0";
        public const string DataFile = "locale.tsv";
        public const string StateFile = "state.txt";
        const float InputGrace = 3f;           // a language change this soon after a key press or a click is the player's

        internal static ManualLogSource Log;
        internal LocaleData Data;
        internal string Uk;                     // the target code, "uk"
        internal string Dir;                    // the plugin's folder (its data file, its fonts)
        State state;
        readonly List<Adapter> adapters = new List<Adapter>();
        Adapter primary;                        // the system whose language list is the game's menu
        ConfigEntry<KeyboardShortcut> hotkey;
        ConfigEntry<float> restoreWindow;
        ConfigEntry<bool> driveXUnity;
        float windowUntil, lastInput = -100f;
        StartRule startRule;                    // the game's re-apply of its saved language after the window, once a start
        string lastKind;                        // the last input's kind ("a key", "a click", "a gamepad button") - for the log
        string expected;                        // a language we selected ourselves: its change is not the player's choice
        string why;                             // why Ukrainian is being selected (the log line)
        bool wantUk, off, xunitySeen, inputBroken;
        int xunityWant = -1;                    // XUnity's overlay: 1 on, 0 off, -1 nothing to do

        void Awake()
        {
            Log = Logger;
            // the LEFT Alt: on Windows AltGr (the right Alt) is Ctrl+Alt - and Luma Island's Ctrl+L is its bug reporter
            hotkey = Config.Bind("General", "Hotkey", new KeyboardShortcut(KeyCode.L, KeyCode.LeftAlt),
                "Switches the game between Ukrainian and the language chosen before it (English when that was Russian). The left Alt: AltGr is Ctrl+Alt on Windows");
            restoreWindow = Config.Bind("General", "RestoreWindowSeconds", 15f,
                "For this many seconds after the start and after each scene load, a language change that no key press or click came before is the game restoring its saved language: Ukrainian is put back when it was the last choice");
            driveXUnity = Config.Bind("General", "DriveXUnity", true,
                "XUnity.AutoTranslator's text overlay is on only while Ukrainian is selected, so English stays English");
            string dir = Path.GetDirectoryName(Info.Location);
            Dir = dir;
            string error;
            Data = LocaleData.Read(Path.Combine(dir, DataFile), out error);
            if (Data == null) { Log.LogError("LocaForge.Locale: " + error + " - the plugin stays off"); off = true; return; }
            Uk = Data.Target;
            state = State.Read(Path.Combine(dir, StateFile));
            // the look in the game (look.tsv, watched while the game runs) and the lines by their text: before the adapters
            try { LookRuntime.Start(dir, Data); }
            catch (Exception e) { Log.LogWarning("LocaForge.Locale: the look: " + e.Message); }
#if LF_UL
            adapters.Add(new UlAdapter(this));
#endif
#if LF_I2 || LF_I2_OLD
            adapters.Add(new I2Adapter(this));
#endif
#if LF_DS
            adapters.Add(new DsAdapter(this));
#endif
#if LF_TC
            adapters.Add(new TcAdapter(this));
#endif
            if (adapters.Count == 0) { Log.LogError("LocaForge.Locale: built without a localization system - the plugin stays off"); off = true; return; }
            foreach (Adapter a in adapters)
            {
                try { a.Early(); }
                catch (Exception e) { Log.LogWarning("LocaForge.Locale: " + a.Name + ": " + e.Message); }
            }
            windowUntil = Time.realtimeSinceStartup + restoreWindow.Value;
            startRule = new StartRule(Time.realtimeSinceStartup);
            SceneManager.sceneLoaded += OnSceneLoaded;
            Log.LogInfo("LocaForge.Locale " + Version + ": " + Data.Count + " lines (" + Data.Summary() + "), source '" + Data.Source
                + "', last choice '" + (state.Last ?? "none: the first start") + "', hotkey " + hotkey.Value);
            // the per-frame work runs on an object of our own, hidden and kept across scenes: a game may destroy the
            // BepInEx manager's object with every plugin on it (Luma Island does, right after the start - seen in its log)
            try
            {
                var go = new GameObject("LocaForge.Locale");
                go.hideFlags = HideFlags.HideAndDontSave;
                DontDestroyOnLoad(go);
                go.AddComponent<Driver>().Host = this;
                driven = true;
            }
            catch (Exception e) { Log.LogWarning("LocaForge.Locale: no object of its own (" + e.Message + ") - runs on BepInEx's"); }
        }

        internal bool driven;                     // our own object's Driver calls Frame(); else the plugin's Update does

        void OnSceneLoaded(Scene scene, LoadSceneMode mode)
        {
            windowUntil = Time.realtimeSinceStartup + restoreWindow.Value;   // a menu scene restores its saved language
            foreach (Adapter a in adapters) if (!a.Failed) a.OnScene();      // a scene brings sources / tables of its own
        }

        /// <summary>The system whose language list is the game's menu: only its changes are the player's or the game's.</summary>
        internal Adapter Primary { get { return primary; } }

        bool ran;
        float waitSaidAt = -1f;

        void Update() { if (!driven) Frame(); }

        internal void Frame()
        {
            if (off) return;
            if (!ran) { ran = true; Log.LogInfo("LocaForge.Locale: running (frame " + Time.frameCount + (driven ? ", on its own object" : "") + ")"); }
            try { Step(); }
            catch (Exception e) { Log.LogError("LocaForge.Locale: " + e); off = true; }
            if (primary == null && !off && Time.realtimeSinceStartup - waitSaidAt >= 10f)   // a system that never gets
            {                                                                               // ready: said, not silent
                waitSaidAt = Time.realtimeSinceStartup;
                foreach (Adapter a in adapters)
                {
                    if (a.Failed || a.Ready) continue;
                    string w;
                    try { w = a.Waiting; } catch (Exception e) { w = e.GetType().Name + ": " + e.Message; }
                    Log.LogInfo("LocaForge.Locale: " + a.Name + " not ready yet: " + w);
                }
            }
        }

        // the BepInEx manager's object destroyed by the game: said in the log (the work goes on on our own object)
        void OnDestroy() { if (!off) Log.LogInfo("LocaForge.Locale: BepInEx's manager object is gone (destroyed by the game, or the game quits)" + (driven ? " - the plugin goes on on its own object" : " - the plugin stops here")); }

        // the first start -> Ukrainian; internal: Team Cherry's adapter answers the game's own restore with it
        internal bool RememberedUk { get { return state.Last == null || Same(state.Last, Uk); } }

        void Step()
        {
            LookRuntime.Poll();                                   // look.tsv changed? the overflow list to write? (once a second)
            NoteInput();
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
                        if (SelectSafe(Uk))
                        {
                            Log.LogInfo("LocaForge.Locale: Ukrainian selected (" + why + ")");
                            bool first = !startRule.Armed && startRule.From == null;
                            startRule.Switched(cur);                  // the first switch: the game's start language
                            if (first && startRule.Armed) Log.LogInfo("LocaForge.Locale: the start rule waits for the game's first change back to '" + cur + "' (within " + StartRule.Within + " s of the start, once; a key, click or gamepad button before it doesn't matter)");
                        }
                        else { expected = null; Log.LogWarning("LocaForge.Locale: Ukrainian could not be selected"); }
                    }
                }
            }
            if (hotkey.Value.IsDown()) toggleWanted = true;          // pressed while a scene loads: done once it is loaded
            if (toggleWanted && CanSwitch("the hotkey")) { toggleWanted = false; Toggle(); }
            if (xunityWant >= 0)
            {
                if (!driveXUnity.Value) xunityWant = -1;
                else if (XUnityOverlay.Set(xunityWant == 1) != 0) xunityWant = -1;   // 0 = XUnity not up yet: next frame
            }
        }

        bool toggleWanted;
        float loadSaidAt = -100f;

        /// <summary>A language switch is made only while no scene is loading - said in the log (every 10 s) while it
        /// waits. A switch makes Unity Localization release the old tables and (InitializeSynchronously, Haste's
        /// settings) wait for its initialization right there, starting with the asset bundles being unloaded; made
        /// inside the game's own async scene load, that wait drove the load to its end and never came back: Haste
        /// hung both times (the second check, 2026-12-03: `selecting Ukrainian` at frame 1, the main menu's scene
        /// finishing in Player.log, then nothing). The game's own switches come from its menu, with no scene loading.</summary>
        bool CanSwitch(string what)
        {
            string scene = LoadingScene();
            if (scene == null) return true;
            if (Time.realtimeSinceStartup - loadSaidAt >= 10f)
            {
                loadSaidAt = Time.realtimeSinceStartup;
                Log.LogInfo("LocaForge.Locale: " + what + " waits - the game is loading the scene '" + scene + "'");
            }
            return false;
        }

        /// <summary>A scene that is still loading (or unloading): it is in the scene list with isLoaded false from the
        /// moment the game asks for it. null when every scene is loaded.</summary>
        static string LoadingScene()
        {
            try
            {
                for (int i = 0; i < SceneManager.sceneCount; i++)
                {
                    Scene s = SceneManager.GetSceneAt(i);
                    if (!s.isLoaded) return string.IsNullOrEmpty(s.name) ? "#" + i : s.name;
                }
            }
            catch (Exception) { }
            return null;
        }

        /// <summary>A key, a mouse click or a gamepad button this frame: BepInEx's UnityInput (the legacy Input - its
        /// anyKeyDown counts a joystick's buttons too - or the Input System's keyboard and mouse, as the hotkey reads
        /// them) and the Input System's Gamepad.current (Pad). Each guarded on its own. Its time counts for the restore
        /// window only; its kind is for the log (StartRule.LastInput).</summary>
        void NoteInput()
        {
            string kind = null;
            if (!inputBroken)
            {
                try
                {
                    IInputSystem input = UnityInput.Current;
                    if (input.GetMouseButtonDown(0) || input.GetMouseButtonDown(1)) kind = "a click";
                    else if (input.anyKeyDown) kind = "a key";
                }
                catch (Exception) { inputBroken = true; }          // no input API: every change in the window counts as the game's
            }
            if (Pad.AnyPressed() && kind != "a click") kind = "a gamepad button";   // the legacy anyKeyDown counts a pad's buttons as keys
            if (kind != null) { lastInput = Time.realtimeSinceStartup; lastKind = kind; }
        }

        /// <summary>The selected language changed (the adapter's event) - the player's choice, the game's restore, or ours.
        /// Two rules tell the game's restore of its saved language from the player's choice: the restore window (within
        /// RestoreWindowSeconds of the start or a scene load, no input just before - Luma Island's main menu) and the start
        /// rule (StartRule: the first change back to the start language within 90 s, once - Morbid Metal's re-apply).</summary>
        internal void OnChanged(string code)
        {
            if (code == null || off) return;
            bool isUk = Same(code, Uk);
            xunitySeen = true;
            xunityWant = isUk ? 1 : 0;
            if (expected != null && Same(code, expected)) { expected = null; return; }
            expected = null;
            float now = Time.realtimeSinceStartup;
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
            if (!SelectSafe(to)) { expected = null; Log.LogWarning("LocaForge.Locale: '" + to + "' could not be selected"); return; }
            state.Last = to; state.Save();
            Log.LogInfo("LocaForge.Locale: " + hotkey.Value + " - switched to '" + to + "'");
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

        internal static bool HasLetter(string s)
        {
            if (s == null) return false;
            foreach (char c in s) if (char.IsLetter(c)) return true;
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

    /// <summary>The plugin's per-frame work, on a hidden object of our own kept across scenes (Plugin.Awake makes it).
    /// The plugin is looked at as a plain C# reference: once the game destroys BepInEx's manager object, Unity's own
    /// == says the plugin's component is null - the plugin itself (its data, adapters, settings) lives on, and this
    /// object is exactly what keeps it running then (Luma Island, the second check: with "Host != null" it never ran).</summary>
    internal sealed class Driver : MonoBehaviour
    {
        internal Plugin Host;
        void Update() { if (!ReferenceEquals(Host, null)) Host.Frame(); }
        void OnDestroy()
        {
            if (ReferenceEquals(Host, null)) return;
            Host.driven = false;                                   // the plugin's own Update takes over, if it is still there
            Plugin.Log.LogInfo("LocaForge.Locale: its own object is gone (the game quits, or destroyed it)");
        }
    }

    /// <summary>A gamepad's buttons through the Input System (Gamepad.current), by reflection: a game may have no Input
    /// System at all, and this plugin is compiled against whatever the game has. BepInEx's UnityInput covers the keys
    /// and the mouse; this adds the Input System's pads, so a menu worked with a pad counts as the player's (the restore
    /// rules). A failure turns it off for the rest of the run, said once.</summary>
    internal static class Pad
    {
        static int mode;                        // 0 not tried yet, 1 read, -1 off
        static PropertyInfo current, pressed;
        static readonly List<PropertyInfo[]> buttons = new List<PropertyInfo[]>();
        static readonly string[] Names = { "buttonSouth", "buttonEast", "buttonWest", "buttonNorth", "startButton", "selectButton",
            "leftShoulder", "rightShoulder", "leftTrigger", "rightTrigger", "leftStickButton", "rightStickButton",
            "dpad.up", "dpad.down", "dpad.left", "dpad.right" };

        /// <summary>A gamepad button went down this frame.</summary>
        public static bool AnyPressed()
        {
            if (mode == 0) Init();
            if (mode < 0) return false;
            try
            {
                object pad = current.GetValue(null, null);
                if (pad == null) return false;                       // no gamepad connected
                foreach (PropertyInfo[] path in buttons)
                {
                    object c = pad;
                    foreach (PropertyInfo p in path) c = c == null ? null : p.GetValue(c, null);
                    if (c != null && (bool)pressed.GetValue(c, null)) return true;
                }
            }
            catch (Exception e) { mode = -1; Plugin.Log.LogInfo("LocaForge.Locale: a gamepad can't be read (" + e.GetType().Name + ": " + e.Message + ") - keys and clicks only"); }
            return false;
        }

        static void Init()
        {
            mode = -1;
            try
            {
                Type pad = Type.GetType("UnityEngine.InputSystem.Gamepad, Unity.InputSystem", false);
                Type button = Type.GetType("UnityEngine.InputSystem.Controls.ButtonControl, Unity.InputSystem", false);
                if (pad == null || button == null) return;          // no Input System: keys and clicks only (said nowhere)
                const BindingFlags st = BindingFlags.Public | BindingFlags.Static, inst = BindingFlags.Public | BindingFlags.Instance;
                current = pad.GetProperty("current", st);
                pressed = button.GetProperty("wasPressedThisFrame", inst);
                foreach (string n in Names)
                {
                    string[] parts = n.Split('.');
                    var path = new PropertyInfo[parts.Length];
                    Type t = pad;
                    for (int i = 0; i < parts.Length && t != null; i++) { path[i] = t.GetProperty(parts[i], inst); t = path[i] == null ? null : path[i].PropertyType; }
                    if (t != null && button.IsAssignableFrom(t)) buttons.Add(path);
                }
                if (current == null || pressed == null || buttons.Count == 0) return;
                mode = 1;
                Plugin.Log.LogInfo("LocaForge.Locale: gamepad buttons read through the Input System (Gamepad.current, " + buttons.Count + " buttons)");
            }
            catch (Exception) { mode = -1; }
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

    /// <summary>The look in the game at run time (the author's plan of 2026-12-11; decisions.md -> "The look in the game"):
    /// look.tsv read at the start and again whenever it changes - its time and size polled once a second (LocaForge rewrites
    /// it while the game runs: the Install tab's slider, an override set in the editor, an agent's `look`), each reload
    /// logged; every line the plugin serves, by its text (LineIndex: a text in the game mapped back to its line); the texts
    /// that don't fit written to overflows.tsv (OverflowLog) at most once a second while something changed - a new list
    /// each start. A system that sizes its texts by it (TcFit) reads Current and follows Version (one more per reload: its
    /// texts are laid out again) and calls Sizing(). A system without such a class (Unity Localization, I2, Dialogue System:
    /// the TextMeshPro namespace - deferred-work.md) gets no look.tsv from LocaForge, so nothing is read or written. Its own
    /// failures cost only the look: the settings before it stay.</summary>
    internal static class LookRuntime
    {
        public const string FileName = "look.tsv", OverflowName = "overflows.tsv";
        const float Every = 1f;                  // the look file's time looked at, the overflow list written: this often (s)
        internal static LookSettings Current = new LookSettings();
        internal static int Version;
        internal static readonly LineIndex Lines = new LineIndex();
        internal static readonly OverflowLog Overflows = new OverflowLog();
        static string lookFile, overFile;
        static DateTime seenTime;
        static long seenSize = -1;
        static float nextAt;
        static bool watch, sizing, saidRead, saidWrite, saidPoll;

        /// <summary>In the plugin's Awake, before the adapters: the lines it serves indexed, look.tsv read when there is one
        /// (LocaForge stages it only for a system that sizes its texts) - and then watched.</summary>
        public static void Start(string dir, LocaleData data)
        {
            lookFile = Path.Combine(dir, FileName);
            overFile = Path.Combine(dir, OverflowName);
            watch = File.Exists(lookFile);
            if (!watch) return;                                   // no system here sizes its texts: nothing to index or watch
            foreach (var sys in data.Systems) foreach (var g in sys.Value) foreach (var k in g.Value) Lines.Add(g.Key, k.Key, k.Value);
            Load(false);
        }

        /// <summary>A system that sizes its texts by the look (TcFit.Hook): this run's overflows.tsv is kept from now on -
        /// written at once (empty: nothing ran past the screen yet).</summary>
        public static void Sizing()
        {
            if (sizing) return;
            sizing = true;
            Overflows.Run = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
            Overflows.Dirty = true;
        }

        /// <summary>Every frame (Plugin.Step): once a second, the look file's time and size - changed: read again; the
        /// overflow list written when something changed. Never throws.</summary>
        public static void Poll()
        {
            try
            {
                float now = Time.realtimeSinceStartup;
                if (now < nextAt) return;
                nextAt = now + Every;
                if (watch)
                {
                    var fi = new FileInfo(lookFile);
                    if (fi.Exists && (fi.LastWriteTimeUtc != seenTime || fi.Length != seenSize)) Load(true);
                }
                if (sizing && Overflows.Dirty) Write();
            }
            catch (Exception e)
            {
                if (saidPoll) return;
                saidPoll = true;
                Plugin.Log.LogWarning("LocaForge.Locale: the look: " + e.Message);
            }
        }

        static void Load(bool again)
        {
            string text;
            DateTime t;
            long n;
            try
            {
                var fi = new FileInfo(lookFile);
                t = fi.LastWriteTimeUtc;
                n = fi.Length;
                text = File.ReadAllText(lookFile, new UTF8Encoding(false));
            }
            catch (Exception e)                                    // LocaForge replacing it this moment: the next second
            {
                if (!saidRead) { saidRead = true; Plugin.Log.LogWarning("LocaForge.Locale: the look: " + FileName + " could not be read (" + e.Message + ") - tried again every second"); }
                return;
            }
            seenTime = t;
            seenSize = n;
            string error;
            LookSettings s = LookSettings.Parse(text, out error);
            if (s == null) { Plugin.Log.LogWarning("LocaForge.Locale: the look: " + FileName + " - " + error + " - the settings before stay (" + Current.Summary() + ")"); return; }
            Current = s;
            Version++;
            Plugin.Log.LogInfo("LocaForge.Locale: the look " + (again ? "reloaded (" + FileName + " changed)" : "read") + ": " + s.Summary());
        }

        static void Write()
        {
            try
            {
                File.WriteAllText(overFile, Overflows.Text(), new UTF8Encoding(false));
                Overflows.Dirty = false;
            }
            catch (Exception e)                                    // LocaForge reading it this moment: the next second
            {
                if (saidWrite) return;
                saidWrite = true;
                Plugin.Log.LogWarning("LocaForge.Locale: the look: " + OverflowName + " could not be written (" + e.Message + ") - tried again every second");
            }
        }
    }

    // ---- the pure look classes (no Unity: test/look.test.mjs compiles them with csc and runs them) ----

    /// <summary>The look in the game's settings: a scale for every Ukrainian text (a share of its own size), the fit on or
    /// off and its smallest size, and for one text a scale - and a wrap switch - of its own, matched by its place in the
    /// game (the object path: "/"-separated names, the text's own object last, matched against the end of the text's
    /// path; a leading "/" = from the scene's root) or by the line whose text the plugin served into it (group + key). An
    /// override's scale REPLACES the global one for that text; a path override comes before a line's (the place is more
    /// particular), and of the paths the longest that matches. LocaForge writes look.tsv (src/install/look.mjs lookText)
    /// in a line format read without a JSON library: "LocaForge.Look", "1"; scale / fit (1, 0) / min / weight (the
    /// Cyrillic glyphs' dilation, TcWeight - since 2026-12-12: a plugin from before ignores the line); an override per
    /// line - "L", group, key, scale, wrap or "P", path, scale, wrap (tab-separated; wrap "" = the text's own, "1" on, "0"
    /// off; fields escaped as the data file's) - and "count", N last: a file cut short is refused, so the settings before it
    /// stay. Numbers out of range are clamped (the same ranges as look.mjs LOOK_LIMITS).</summary>
    internal sealed class LookSettings
    {
        public const string Format = "LocaForge.Look";
        public const double ScaleLo = 0.5, ScaleHi = 1.5, RuleLo = 0.3, RuleHi = 2, MinLo = 0.3, MinHi = 1, MinDefault = 0.55, WeightLo = -0.5, WeightHi = 0.5;
        public double Scale = 1, Min = MinDefault, Weight;
        public bool Fit = true;
        readonly Dictionary<string, LookRule> lines = new Dictionary<string, LookRule>(StringComparer.Ordinal);
        readonly List<LookRule> paths = new List<LookRule>();

        public int Count { get { return lines.Count + paths.Count; } }
        public bool HasLines { get { return lines.Count > 0; } }
        public bool HasPaths { get { return paths.Count > 0; } }
        /// <summary>Nothing set but the fit (and the weight - the glyphs' materials, no layout): every text at its own size.</summary>
        public bool Plain { get { return Math.Abs(Scale - 1) < 1e-9 && Count == 0; } }

        public static LookSettings Parse(string text, out string error)
        {
            error = null;
            var s = new LookSettings();
            int declared = -1, rules = 0;
            bool header = false;
            string[] rows = (text ?? "").Split('\n');
            for (int n = 0; n < rows.Length; n++)
            {
                string line = rows[n];
                if (line.Length > 0 && line[line.Length - 1] == '\r') line = line.Substring(0, line.Length - 1);
                if (line.Length == 0) continue;
                string[] f = line.Split('\t');
                if (!header)
                {
                    if (f.Length < 2 || f[0] != Format || f[1] != "1") { error = "not a LocaForge look file (version 1)"; return null; }
                    header = true;
                    continue;
                }
                double v;
                if (f[0] == "L" || f[0] == "P")
                {
                    bool byLine = f[0] == "L";
                    if (f.Length != (byLine ? 5 : 4)) { error = "line " + (n + 1) + ": an override by " + (byLine ? "line has 5" : "path has 4") + " fields"; return null; }
                    int at = byLine ? 3 : 2;
                    if (!LookText.Number(f[at], out v)) { error = "line " + (n + 1) + ": no scale"; return null; }
                    rules++;
                    var r = new LookRule { Scale = Clamp(v, RuleLo, RuleHi), Wrap = f[at + 1] == "1" ? 1 : f[at + 1] == "0" ? 0 : -1, Order = rules };
                    if (byLine)
                    {
                        r.Group = LookText.Unescape(f[1]);
                        r.Key = LookText.Unescape(f[2]);
                        s.lines[LineId(r.Group, r.Key)] = r;
                    }
                    else
                    {
                        r.Path = LookText.Unescape(f[1]);
                        r.Anchored = r.Path.TrimStart().StartsWith("/", StringComparison.Ordinal);
                        r.Segs = Segments(r.Path);
                        if (r.Segs.Length > 0) s.paths.Add(r);
                    }
                    continue;
                }
                string val = f.Length > 1 ? LookText.Unescape(f[1]) : "";
                if (f[0] == "scale") { if (!LookText.Number(val, out v)) { error = "line " + (n + 1) + ": no scale"; return null; } s.Scale = Clamp(v, ScaleLo, ScaleHi); }
                else if (f[0] == "fit") s.Fit = val == "1";
                else if (f[0] == "min") { if (!LookText.Number(val, out v)) { error = "line " + (n + 1) + ": no minimum"; return null; } s.Min = Clamp(v, MinLo, MinHi); }
                else if (f[0] == "weight") { if (!LookText.Number(val, out v)) { error = "line " + (n + 1) + ": no weight"; return null; } s.Weight = Clamp(v, WeightLo, WeightHi); }
                else if (f[0] == "count") { if (!int.TryParse(val, NumberStyles.None, CultureInfo.InvariantCulture, out declared)) declared = -1; }
                // another key: a newer LocaForge's - ignored
            }
            if (!header) { error = "the look file is empty"; return null; }
            if (declared != rules) { error = "incomplete: " + rules + " overrides, " + declared + " expected"; return null; }
            // the longest path first; of the same length, the one given first (List.Sort alone is not stable)
            s.paths.Sort(delegate (LookRule a, LookRule b) { int c = b.Segs.Length.CompareTo(a.Segs.Length); return c != 0 ? c : a.Order.CompareTo(b.Order); });
            return s;
        }

        static double Clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }

        public static string LineId(string group, string key) { return group + "\u0001" + key; }

        /// <summary>A path's names: split at "/", each trimmed, the empty ones left out.</summary>
        public static string[] Segments(string path)
        {
            var o = new List<string>();
            foreach (string p in (path ?? "").Split('/')) { string t = p.Trim(); if (t.Length > 0) o.Add(t); }
            return o.ToArray();
        }

        /// <summary>The override of a text by its line (the group and key the plugin served into it); null: none.</summary>
        public LookRule ForLine(string group, string key)
        {
            LookRule r;
            return group != null && key != null && lines.TryGetValue(LineId(group, key), out r) ? r : null;
        }

        /// <summary>The override of a text by its place: `nameAt(0)` = the text's own object's name, 1 = its parent's, ... -
        /// null past the scene's root. The longest path that matches; null: none.</summary>
        public LookRule ForPath(Func<int, string> nameAt)
        {
            foreach (LookRule r in paths) if (Matches(r, nameAt)) return r;
            return null;
        }

        public static bool Matches(LookRule r, Func<int, string> nameAt)
        {
            string[] segs = r.Segs;
            for (int i = 0; i < segs.Length; i++)
            {
                string name = nameAt(i);
                if (name == null || name != segs[segs.Length - 1 - i]) return false;
            }
            return !r.Anchored || nameAt(segs.Length) == null;
        }

        public string Summary()
        {
            int byPath = paths.Count, byLine = lines.Count;
            return "scale " + Pct(Scale) + ", the fit " + (Fit ? "on (down to " + Pct(Min) + " of a text's own size)" : "off") + ", "
                + (Weight != 0 ? "weight " + Weight.ToString("+0.##;-0.##", CultureInfo.InvariantCulture) + ", " : "")
                + (byLine + byPath) + " override(s)" + (byLine + byPath > 0 ? " (" + byLine + " by line, " + byPath + " by path)" : "");
        }

        static string Pct(double v) { return Math.Round(v * 100).ToString("0", CultureInfo.InvariantCulture) + "%"; }
    }

    /// <summary>One text's own look: by its line (Group + Key) or its place (Path: Segs, Anchored = from the root); its
    /// Scale (a share of its own size - instead of the global one) and Wrap (-1 = the text's own, 0 off, 1 on).</summary>
    internal sealed class LookRule
    {
        public string Group, Key, Path;
        public string[] Segs;
        public bool Anchored;
        public double Scale = 1;
        public int Wrap = -1, Order;
    }

    /// <summary>A line the plugin serves: its group (a Team Cherry sheet, a string table...) and key.</summary>
    internal sealed class LineRef { public string Group, Key; }

    /// <summary>Every line the plugin serves, by its text: what a text in the game shows is mapped back to its line (the
    /// look's overrides by line; the overflow list's group and key). The text exactly; else loosely (Loose: the line
    /// breaks and white space collapsed, the rich-text tags out - br / page as a space) - a game that adds a tag or a
    /// line break to our line. One text may be several lines' (all are listed, in the data file's order).</summary>
    internal sealed class LineIndex
    {
        readonly Dictionary<string, List<LineRef>> exact = new Dictionary<string, List<LineRef>>(StringComparer.Ordinal);
        readonly Dictionary<string, List<LineRef>> loose = new Dictionary<string, List<LineRef>>(StringComparer.Ordinal);
        public int Count;

        public void Add(string group, string key, string text)
        {
            if (string.IsNullOrEmpty(text)) return;                 // a line left blank on purpose shows nothing to find
            var r = new LineRef { Group = group, Key = key };
            Put(exact, text, r);
            string l = Loose(text);
            if (l.Length > 0) Put(loose, l, r);
            Count++;
        }

        static void Put(Dictionary<string, List<LineRef>> d, string k, LineRef r)
        {
            List<LineRef> list;
            if (!d.TryGetValue(k, out list)) { list = new List<LineRef>(1); d[k] = list; }
            list.Add(r);
        }

        /// <summary>The lines whose text a game text shows; null: none of ours.</summary>
        public List<LineRef> Find(string shown)
        {
            if (string.IsNullOrEmpty(shown)) return null;
            List<LineRef> r;
            if (exact.TryGetValue(shown, out r)) return r;
            string l = Loose(shown);
            return l.Length > 0 && loose.TryGetValue(l, out r) ? r : null;
        }

        public static string Loose(string s)
        {
            var sb = new StringBuilder(s.Length);
            bool space = false;
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c == '<')
                {
                    int e = s.IndexOf('>', i + 1);
                    if (e > i + 1 && e - i <= 64 && s.IndexOf('<', i + 1, e - i - 1) < 0)
                    {
                        string tag = s.Substring(i + 1, e - i - 1).Trim().TrimStart('/').ToLowerInvariant();
                        if (tag == "br" || tag == "page" || tag == "p" || tag.StartsWith("br ", StringComparison.Ordinal)) space = true;
                        i = e;
                        continue;
                    }
                }
                if (char.IsWhiteSpace(c)) { space = true; continue; }
                if (space && sb.Length > 0) sb.Append(' ');
                space = false;
                sb.Append(c);
            }
            return sb.ToString();
        }
    }

    /// <summary>The texts that don't fit: each Ukrainian text that ran past the screen at the size the look gives it - its
    /// place (the object path from the scene's root), its line when known (group / key: LineIndex), its text, its own size,
    /// the look's size for it (Base), the size the fit gives it (never below the look's minimum), the size it would fit at
    /// (Need) and whether it is still too wide at the minimum (Floored). One entry per place and text, updated as the game
    /// lays it out again, dropped once it fits at the look's size (an override set while the game runs); at most Max.
    /// Text() = overflows.tsv: "LocaForge.Overflows", "1"; "run", the time the game started (UTC); "O", path, group, key,
    /// text, size, base, fitted, need, floored (1 / 0) per text; "count", N last - LocaForge reads it (src/install/look.mjs
    /// parseOverflows) for the Install tab's list and the agents' `overflows`.</summary>
    internal sealed class OverflowLog
    {
        public const string Format = "LocaForge.Overflows";
        public const int Max = 500;
        sealed class Item { public string Path, Group, Key, Text; public double Size, Base, Fitted, Need; public bool Floored; public long Order; }
        readonly Dictionary<string, Item> items = new Dictionary<string, Item>(StringComparer.Ordinal);
        long order;
        public string Run = "";
        public bool Dirty;
        public int Count { get { return items.Count; } }

        static string Id(string path, string text) { return path + "\u0001" + text; }
        static bool Near(double a, double b) { return Math.Abs(a - b) < 0.005 || (double.IsInfinity(a) && double.IsInfinity(b)); }

        /// <summary>A text that ran past the screen at the look's size: added, or its numbers updated. True = changed.</summary>
        public bool Put(string path, string group, string key, string text, double size, double baseSize, double fitted, double need, bool floored)
        {
            string id = Id(path, text);
            Item it;
            if (!items.TryGetValue(id, out it))
            {
                if (items.Count >= Max) return false;
                it = new Item { Path = path, Text = text, Order = order++ };
                items[id] = it;
            }
            else if (it.Group == group && it.Key == key && Near(it.Size, size) && Near(it.Base, baseSize) && Near(it.Fitted, fitted) && Near(it.Need, need) && it.Floored == floored) return false;
            it.Group = group; it.Key = key; it.Size = size; it.Base = baseSize; it.Fitted = fitted; it.Need = need; it.Floored = floored;
            Dirty = true;
            return true;
        }

        /// <summary>The text fits at the look's size now: off the list. True = it was on it.</summary>
        public bool Drop(string path, string text)
        {
            if (!items.Remove(Id(path, text))) return false;
            Dirty = true;
            return true;
        }

        public string Text()
        {
            var list = new List<Item>(items.Values);
            list.Sort(delegate (Item a, Item b) { return a.Order.CompareTo(b.Order); });
            var sb = new StringBuilder();
            sb.Append(Format).Append("\t1\n").Append("run\t").Append(LookText.Escape(Run)).Append('\n');
            foreach (Item i in list)
            {
                sb.Append("O\t").Append(LookText.Escape(i.Path)).Append('\t').Append(LookText.Escape(i.Group ?? "")).Append('\t').Append(LookText.Escape(i.Key ?? ""))
                    .Append('\t').Append(LookText.Escape(i.Text)).Append('\t').Append(LookText.Num(i.Size)).Append('\t').Append(LookText.Num(i.Base))
                    .Append('\t').Append(LookText.Num(i.Fitted)).Append('\t').Append(LookText.Num(i.Need)).Append('\t').Append(i.Floored ? "1" : "0").Append('\n');
            }
            sb.Append("count\t").Append(list.Count.ToString(CultureInfo.InvariantCulture)).Append('\n');
            return sb.ToString();
        }
    }

    /// <summary>The look files' fields: escaped as the data file's (backslash, tab, LF, CR - LocaleData.Unescape), numbers
    /// with a "." whatever the PC's culture.</summary>
    internal static class LookText
    {
        public static string Escape(string s)
        {
            if (s == null) return "";
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
                if (c == '\\') sb.Append("\\\\");
                else if (c == '\t') sb.Append("\\t");
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\r') sb.Append("\\r");
                else sb.Append(c);
            }
            return sb.ToString();
        }

        public static string Unescape(string s)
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

        public static bool Number(string s, out double v)
        {
            return double.TryParse((s ?? "").Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out v) && !double.IsNaN(v) && !double.IsInfinity(v);
        }

        public static string Num(double v)
        {
            if (double.IsPositiveInfinity(v)) return "Infinity";
            return v.ToString("0.##", CultureInfo.InvariantCulture);
        }
    }
    // ---- end of the pure look classes ----

#if LF_UL
    /// <summary>Unity Localization. "uk" goes into the available locales the moment the game's own list has loaded (the
    /// locales provider's preload - the game reads its saved language from that list); the tables come from UkLocator /
    /// UkTableProvider: UL asks Addressables for "&lt;collection&gt;_uk" (LoadTableOperation, every UL version), the locator
    /// answers for every collection the game has in English, the provider copies the English table and puts our
    /// translations in by the entry id (the key LocaForge extracted: the SharedTableData id). The game's own table
    /// provider (Haste's) is never touched: UL asks it first and comes to Addressables only when it declines.</summary>
    internal sealed class UlAdapter : Adapter
    {
        readonly Dictionary<string, Dictionary<long, string>> tables = new Dictionary<string, Dictionary<long, string>>(StringComparer.Ordinal);
        readonly Dictionary<string, LocalizationTable> built = new Dictionary<string, LocalizationTable>(StringComparer.Ordinal);
        int entries, badKeys;
        bool hooked, registered;
        Locale uk, source;
        UkLocator locator;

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
                if (t.Count > 0) tables[g.Key] = t;
            }
        }

        public override string Name { get { return "Unity Localization"; } }

        AsyncOperationHandle preload;                     // the game's locale list loading (hooked)

        public override bool Init()
        {
            if (registered) return true;
            if (Failed) return false;
            if (hooked)
            {
                // its Completed event registers us; the handle is also looked at every frame - an event that never
                // comes (a handle UL recycled) doesn't leave the plugin waiting for ever
                if (!preload.IsValid() || preload.IsDone) Register();
                return registered;
            }
            if (!LocalizationSettings.HasSettings) return false;
            ILocalesProvider provider = LocalizationSettings.AvailableLocales;
            if (provider == null) return false;
            hooked = true;
            var pre = provider as IPreloadRequired;
            if (pre != null)
            {
                // the game's locale list loads (Clear + every "Locale" asset): uk added before that would be cleared
                AsyncOperationHandle op = pre.PreloadOperation;
                if (op.IsValid() && !op.IsDone) { preload = op; op.Completed += delegate(AsyncOperationHandle h) { Register(); }; return false; }
            }
            Register();
            return registered;
        }

        public override string Waiting
        {
            get
            {
                if (!hooked)
                {
                    bool has = LocalizationSettings.HasSettings;
                    return "settings " + (has ? "found" : "not found") + (has ? ", locales provider " + (LocalizationSettings.AvailableLocales == null ? "none" : LocalizationSettings.AvailableLocales.GetType().Name) : "");
                }
                return "the game's locale list " + (!preload.IsValid() ? "(no handle)" : preload.IsDone ? "loaded" : "loading, " + (int)(preload.PercentComplete * 100) + "%");
            }
        }

        void Register()
        {
            if (registered || Failed) return;
            try
            {
                ILocalesProvider provider = LocalizationSettings.AvailableLocales;
                var ukId = new LocaleIdentifier(Host.Uk);
                string own = null;   // by the base, as I2 / DS and the install's check: an update's uk-UA counts (inventory 8 #4)
                foreach (Locale l in provider.Locales) if (l != null && Plugin.LangIs(l.Identifier.Code, Host.Uk)) { own = l.Identifier.Code; break; }
                if (own != null)
                {
                    Plugin.Log.LogWarning("LocaForge.Locale: the game has its own '" + own + "' locale - LocaForge's tables stay out");
                    Failed = true;
                    return;
                }
                source = Exact(provider, Host.Data.Source);
                if (source == null) foreach (Locale l in provider.Locales) if (l != null && l.Identifier.Code != null && l.Identifier.Code.StartsWith("en", StringComparison.OrdinalIgnoreCase)) { source = l; break; }
                if (source == null) { Plugin.Log.LogError("LocaForge.Locale: the game has no English locale ('" + Host.Data.Source + "') to build the Ukrainian tables from"); Failed = true; return; }
                uk = Locale.CreateLocale(ukId);
                uk.LocaleName = Host.Data.Native;
                uk.name = Host.Data.Native + " (" + Host.Uk + ")";
                uk.hideFlags = HideFlags.DontUnloadUnusedAsset;
                var rp = new UkTableProvider(this);
                Addressables.ResourceManager.ResourceProviders.Add(rp);
                locator = new UkLocator(rp.ProviderId, Host.Uk, source.Identifier.Code);
                Addressables.AddResourceLocator(locator, null, null);
                provider.AddLocale(uk);
                LocalizationSettings.SelectedLocaleChanged += OnSelected;
                registered = true;
                var missing = new List<string>();
                foreach (string name in tables.Keys) if (!locator.HasSource(name, typeof(StringTable))) missing.Add(name);
                Plugin.Log.LogInfo(string.Format("LocaForge.Locale: {0} registered, {1} tables, {2} entries ({3} of the tables found in the game; English = '{4}')",
                    Host.Uk, tables.Count, entries, tables.Count - missing.Count, source.Identifier.Code));
                if (missing.Count > 0) Plugin.Log.LogWarning("LocaForge.Locale: not among the game's string tables (left out): " + Plugin.Join(missing, 20));
                if (badKeys > 0) Plugin.Log.LogWarning("LocaForge.Locale: " + badKeys + " lines whose key is not a table entry id (left out)");
            }
            catch (Exception e) { Failed = true; Plugin.Log.LogError("LocaForge.Locale: Unity Localization could not be set up: " + e); }
        }

        /// <summary>The locale with exactly this code (GetLocale may answer with a fallback locale instead).</summary>
        static Locale Exact(ILocalesProvider provider, string code)
        {
            foreach (Locale l in provider.Locales) if (l != null && Plugin.Same(l.Identifier.Code, code)) return l;
            return null;
        }

        void OnSelected(Locale l)
        {
            try { Changed(l != null ? l.Identifier.Code : null); }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: " + e); }
        }

        public override string Current
        {
            get
            {
                if (!registered) return null;
                AsyncOperationHandle<Locale> op = LocalizationSettings.SelectedLocaleAsync;
                if (!op.IsValid() || !op.IsDone || op.Result == null) return null;
                return op.Result.Identifier.Code;
            }
        }

        public override string SourceCode { get { return source != null ? source.Identifier.Code : null; } }

        public override bool Has(string code) { return registered && (Plugin.Same(code, Host.Uk) || Exact(LocalizationSettings.AvailableLocales, code) != null); }

        public override bool Select(string code)
        {
            if (!registered) return false;
            Locale l = Plugin.Same(code, Host.Uk) ? uk : Exact(LocalizationSettings.AvailableLocales, code);
            if (l == null) return false;
            LocalizationSettings.SelectedLocale = l;
            return true;
        }

        /// <summary>UkTableProvider.Provide: the Ukrainian copy of one English table (StringTable or AssetTable), built once.</summary>
        internal void Provide(ProvideHandle h)
        {
            string name = h.Location.InternalId;
            if (h.Location.ResourceType == typeof(AssetTable)) Build<AssetTable>(h, name);
            else Build<StringTable>(h, name);
        }

        void Build<T>(ProvideHandle h, string name) where T : LocalizationTable
        {
            try
            {
                string id = typeof(T).Name + ":" + name;
                LocalizationTable have;
                if (built.TryGetValue(id, out have) && have != null) { h.Complete((T)have, true, null); return; }
                AsyncOperationHandle<T> op = Addressables.LoadAssetAsync<T>(name + "_" + source.Identifier.Code);
                Plugin.Log.LogInfo("LocaForge.Locale: table '" + name + "' (" + typeof(T).Name + ") asked for - its English " + (op.IsDone ? "is loaded" : "is loading"));
                bool done = false;
                Action finish = delegate
                {
                    if (done) return;
                    done = true;
                    if (op.Status != AsyncOperationStatus.Succeeded || op.Result == null)
                    {
                        h.Complete<T>(null, false, new Exception("LocaForge.Locale: the English table '" + name + "' did not load"));
                        return;
                    }
                    T table = Copy(op.Result, name);
                    built[id] = table;
                    h.Complete(table, true, null);
                };
                if (op.IsDone) { finish(); return; }
                op.Completed += delegate(AsyncOperationHandle<T> x) { finish(); };
                h.SetWaitForCompletionCallback(delegate
                {
                    Plugin.Log.LogInfo("LocaForge.Locale: table '" + name + "': the game waits for it synchronously");
                    if (!op.IsDone) op.WaitForCompletion();
                    finish();
                    return true;
                });
            }
            catch (Exception e)
            {
                Plugin.Log.LogError("LocaForge.Locale: the table '" + name + "': " + e);
                h.Complete<T>(null, false, e);
            }
        }

        T Copy<T>(T from, string name) where T : LocalizationTable
        {
            T to = ScriptableObject.CreateInstance<T>();
            to.name = name + "_" + Host.Uk;
            to.hideFlags = HideFlags.DontUnloadUnusedAsset;
            to.SharedData = from.SharedData;
            to.LocaleIdentifier = uk.Identifier;
            var strings = from as StringTable;
            if (strings != null) CopyStrings(to as StringTable, strings, name);
            else
            {
                var assets = from as AssetTable;
                var into = to as AssetTable;
                if (assets != null && into != null) foreach (AssetTableEntry e in assets.Values) if (e != null) into.AddEntry(e.KeyId, e.LocalizedValue);
            }
            return to;
        }

        void CopyStrings(StringTable to, StringTable from, string name)
        {
            Dictionary<long, string> ours;
            tables.TryGetValue(name, out ours);
            int n = 0, mine = 0, gone = 0;
            foreach (StringTableEntry e in from.Values)
            {
                if (e == null) continue;
                string text = null;
                bool translated = ours != null && ours.TryGetValue(e.KeyId, out text) && !string.IsNullOrEmpty(text);
                StringTableEntry c = to.AddEntry(e.KeyId, translated ? text : e.Value);
                if (c != null) c.IsSmart = e.IsSmart;
                n++;
                if (translated) mine++;
            }
            if (ours != null) foreach (long k in ours.Keys) if (from.GetEntry(k) == null) gone++;
            Plugin.Log.LogInfo("LocaForge.Locale: table '" + name + "': " + n + " entries, " + mine + " in Ukrainian"
                + (gone > 0 ? ", " + gone + " of our lines are no longer in the game" : ""));
        }
    }

    /// <summary>Answers Addressables for "&lt;collection&gt;_uk" (and UL's "Locale-uk" label) of a StringTable / AssetTable
    /// type - only where the game has "&lt;collection&gt;_&lt;English&gt;" of that type, found through its other locators.
    /// AllLocations is a plain public property: Addressables 2.x has it on IResourceLocator, 1.x doesn't.</summary>
    internal sealed class UkLocator : IResourceLocator
    {
        readonly string providerId, suffix, sourceSuffix, label, sourceLabel;
        readonly Dictionary<string, IResourceLocation> made = new Dictionary<string, IResourceLocation>(StringComparer.Ordinal);

        public UkLocator(string providerId, string code, string sourceCode)
        {
            this.providerId = providerId;
            suffix = "_" + code;
            sourceSuffix = "_" + sourceCode;
            label = "Locale-" + code;                              // UL's table label (AddressHelper.FormatAssetLabel)
            sourceLabel = "Locale-" + sourceCode;
        }

        public string LocatorId { get { return "LocaForge.Locale"; } }
        public IEnumerable<object> Keys { get { return new object[0]; } }
        public IEnumerable<IResourceLocation> AllLocations { get { return new IResourceLocation[0]; } }

        public bool Locate(object key, Type type, out IList<IResourceLocation> locations)
        {
            locations = null;
            string s = key as string;
            if (s == null || (type != typeof(StringTable) && type != typeof(AssetTable))) return false;
            if (s == label)
            {
                var list = new List<IResourceLocation>();
                foreach (IResourceLocation l in Source(sourceLabel, type))
                {
                    string pk = l.PrimaryKey;
                    if (pk != null && pk.EndsWith(sourceSuffix, StringComparison.Ordinal)) list.Add(Make(pk.Substring(0, pk.Length - sourceSuffix.Length), type));
                }
                if (list.Count == 0) return false;
                locations = list;
                Said(s, type, list.Count);
                return true;
            }
            if (!s.EndsWith(suffix, StringComparison.Ordinal) || s.Length == suffix.Length) return false;
            string name = s.Substring(0, s.Length - suffix.Length);
            if (!HasSource(name, type)) return false;
            locations = new List<IResourceLocation> { Make(name, type) };
            Said(s, type, 1);
            return true;
        }

        readonly Dictionary<string, bool> said = new Dictionary<string, bool>(StringComparer.Ordinal);
        void Said(string key, Type type, int n)                     // once per key: what UL asked Addressables for
        {
            string id = type.Name + ":" + key;
            if (said.ContainsKey(id)) return;
            said[id] = true;
            Plugin.Log.LogInfo("LocaForge.Locale: located '" + key + "' (" + type.Name + "): " + n + (n == 1 ? " table" : " tables"));
        }

        internal bool HasSource(string name, Type type) { return Source(name + sourceSuffix, type).Count > 0; }

        static List<IResourceLocation> Source(string key, Type type)
        {
            var all = new List<IResourceLocation>();
            foreach (IResourceLocator other in Addressables.ResourceLocators)
            {
                if (other == null || other is UkLocator) continue;
                IList<IResourceLocation> found;
                try { if (other.Locate(key, type, out found) && found != null) all.AddRange(found); }
                catch (Exception) { }
            }
            return all;
        }

        IResourceLocation Make(string name, Type type)
        {
            string id = type.Name + ":" + name;
            IResourceLocation l;
            if (!made.TryGetValue(id, out l)) { l = new ResourceLocationBase(name + suffix, name, providerId, type); made[id] = l; }
            return l;
        }
    }

    /// <summary>Provides the locations UkLocator made: the adapter builds the table. Release keeps it - switching back to
    /// Ukrainian reuses the same copy.</summary>
    internal sealed class UkTableProvider : ResourceProviderBase
    {
        readonly UlAdapter ul;
        public UkTableProvider(UlAdapter ul) { this.ul = ul; }
        public override Type GetDefaultType(IResourceLocation location) { return location.ResourceType; }
        public override bool CanProvide(Type t, IResourceLocation location) { return t == typeof(StringTable) || t == typeof(AssetTable); }
        public override void Provide(ProvideHandle provideHandle) { ul.Provide(provideHandle); }
        public override void Release(IResourceLocation location, object obj) { }
    }
#endif

#if LF_I2 || LF_I2_OLD
    /// <summary>I2 Localization. Every source in LocalizationManager.Sources (the global "I2Languages" asset and the
    /// scenes' LanguageSource components - a scene's come later, so they are looked for every frame) that has English
    /// gets the language "Ukrainian" (code "uk"; I2 knows a language by its name: CurrentLanguage, its saved
    /// "I2 Language"): AddLanguage grows every term's column, each text term's Ukrainian is our line by the term's name
    /// (the key LocaForge extracted) or its English - never empty; a non-text term (a font, a sprite) keeps the English
    /// asset. A term that holds each language's own name ("LANGUAGE": "English", "Francais"...: the menu's label in
    /// Moonlighter) gets the data file's native name. Our language is never unloaded to I2's cache file (a game whose
    /// languages unload: its English is loaded back first). The selected language is polled (I2's event also fires
    /// for every LocalizeAll); a game whose list is read from I2 (GetAllLanguages) shows "Ukrainian" in its menu.</summary>
    internal sealed class I2Adapter : Adapter
    {
        const string UkName = "Ukrainian";
        // the languages a "this language's own name" term is recognised by: code, English name, the start of its own name
        static readonly string[] Natives = { "fr", "french", "fran", "de", "german", "deutsch", "es", "spanish", "espa",
            "it", "italian", "italiano", "pl", "polish", "polski", "pt", "portuguese", "portugu", "nl", "dutch", "nederlands",
            "sv", "swedish", "svenska", "da", "danish", "dansk", "fi", "finnish", "suomi", "hu", "hungarian", "magyar",
            "id", "indonesian", "bahasa" };
        readonly Dictionary<string, string> terms = new Dictionary<string, string>(StringComparer.Ordinal);
        readonly Dictionary<string, bool> used = new Dictionary<string, bool>(StringComparer.Ordinal);
        readonly List<I2Src> done = new List<I2Src>();
        static FieldInfo curName, curCode;                    // LocalizationManager's own statics: read without starting I2
        static bool looked;
        static I2Adapter current;                             // the Harmony postfix's way back to the adapter
        string last;
        int sources;

        /// <summary>A source gets Ukrainian the moment I2 registers it - a Harmony postfix on LocalizationManager.AddSource
        /// (I2's start-up registers its sources, THEN restores its saved language - "Ukrainian" is there for it; a menu that
        /// reads GetAllLanguages lists it from the first time). Hooking failed (a renamed method): the sources are looked
        /// for every frame, and the plugin's own memory selects Ukrainian.</summary>
        public override void Early()
        {
            current = this;
            MethodInfo add = typeof(I2LM).GetMethod("AddSource", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static, null, new Type[] { typeof(I2Src) }, null);
            if (add == null) { Plugin.Log.LogWarning("LocaForge.Locale: I2's AddSource not found - its sources are looked for every frame"); return; }
            MethodInfo post = typeof(I2Adapter).GetMethod("AfterAddSource", BindingFlags.NonPublic | BindingFlags.Static);
            try { new HarmonyLib.Harmony(Plugin.Id + ".i2").Patch(add, null, new HarmonyLib.HarmonyMethod(post)); }
            catch (Exception e) { Plugin.Log.LogWarning("LocaForge.Locale: I2's AddSource could not be hooked (" + e.Message + ") - its sources are looked for every frame"); return; }
            Plugin.Log.LogInfo("LocaForge.Locale: I2's AddSource hooked - each source gets Ukrainian as I2 registers it");
        }

        static void AfterAddSource(I2Src __0)
        {
            try
            {
                I2Adapter a = current;
                if (a == null || a.Failed || __0 == null || a.done.Contains(__0)) return;
                a.done.Add(__0);
                a.Fill(__0, a.done.Count);
            }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: I2: " + e); }
        }

        public I2Adapter(Plugin host) : base(host)
        {
            Dictionary<string, Dictionary<string, string>> groups;
            if (!host.Data.Systems.TryGetValue("i2", out groups)) return;
            foreach (var g in groups) foreach (var e in g.Value) terms[e.Key] = e.Value;
        }

        public override string Name { get { return "I2 Localization"; } }

        public override bool Init()
        {
            Scan();
            return !Failed && sources > 0 && Current != null;
        }

        public override void Tick()
        {
            Scan();
            string cur = Current;
            if (cur == null || cur == last) return;
            bool first = last == null;
            last = cur;
            if (!first) Changed(cur);
        }

        void Scan()
        {
            List<I2Src> list = I2LM.Sources;
            if (list == null || Failed) return;
            bool filled = false;
            for (int i = 0; i < list.Count; i++)
            {
                I2Src s = list[i];
                if (s == null || done.Contains(s)) continue;
                done.Add(s);
                if (Fill(s, done.Count)) filled = true;
                if (Failed) return;
            }
            if (filled && Plugin.Same(Current, Host.Uk)) I2LM.LocalizeAll(true);   // a source that came late shows at once
        }

        bool Fill(I2Src s, int n)
        {
            List<I2Lang> langs = s.mLanguages;
            List<I2Term> all = s.mTerms;
            if (langs == null || all == null) return false;
            int en = -1, own = -1;
            for (int j = 0; j < langs.Count; j++)
            {
                I2Lang l = langs[j];
                if (l == null) continue;
                if (en < 0 && (Plugin.LangIs(l.Code, Host.Data.Source) || Plugin.LangIs(l.Name, Host.Data.Source))) en = j;
                if (Plugin.LangIs(l.Code, Host.Uk) || Plugin.LangIs(l.Name, Host.Uk)) own = j;
            }
            if (own >= 0)
            {
                Plugin.Log.LogWarning("LocaForge.Locale: the game has its own Ukrainian in I2 ('" + langs[own].Name + "') - LocaForge's lines stay out");
                Failed = true;
                return false;
            }
            if (en < 0) { Plugin.Log.LogInfo("LocaForge.Locale: I2 source " + n + " has no English - left as it is"); return false; }
            if (!langs[en].IsLoaded()) s.LoadLanguage(en, false, false, false, true);   // unloaded to I2's cache: back first
            s.AddLanguage(UkName, Host.Uk);
            int uk = -1;
            for (int j = 0; j < langs.Count; j++) if (langs[j] != null && langs[j].Name == UkName) uk = j;
            if (uk < 0) { Plugin.Log.LogWarning("LocaForge.Locale: I2 source " + n + ": Ukrainian could not be added"); return false; }
            langs[uk].SetCanBeUnLoaded(false);                  // our texts live only in memory: never unloaded
            int count = 0, mine = 0, named = 0, empty = 0;
            var names = new List<string>();
            for (int k = 0; k < all.Count; k++)
            {
                I2Term t = all[k];
                if (t == null) continue;
                if (t.Languages == null) t.Languages = new string[langs.Count];
                if (t.Languages.Length < langs.Count) Array.Resize(ref t.Languages, langs.Count);
                if (t.Flags != null && t.Flags.Length < langs.Count) Array.Resize(ref t.Flags, langs.Count);
                string english = en < t.Languages.Length ? t.Languages[en] : null, text = null;
                bool isText = (int)t.TermType == 0;
                if (isText && SelfName(t, langs, en, uk)) { text = Host.Data.Native; named++; if (t.Term != null) names.Add(t.Term); }
                else if (isText && t.Term != null && terms.TryGetValue(t.Term, out text) && !string.IsNullOrEmpty(text)) { mine++; used[t.Term] = true; }
                else { text = english; if (isText && string.IsNullOrEmpty(english)) empty++; }
                t.Languages[uk] = text;
                count++;
            }
            sources++;
            Plugin.Log.LogInfo("LocaForge.Locale: I2 source " + n + ": Ukrainian added, " + count + " terms, " + mine + " in Ukrainian ("
                + used.Count + " of our " + terms.Count + " lines found so far)" + (empty > 0 ? ", " + empty + " without English text" : "")
                + (named > 0 ? ", the language's own name in " + Plugin.Join(names, 5) : ""));
            return true;
        }

        /// <summary>A term whose columns hold each column's language's own name (English "English", French "Francais",
        /// German "Deutsch") - two such columns besides English say so.</summary>
        static bool SelfName(I2Term t, List<I2Lang> langs, int en, int uk)
        {
            string[] v = t.Languages;
            if (en >= v.Length || v[en] == null || !string.Equals(v[en].Trim(), "English", StringComparison.OrdinalIgnoreCase)) return false;
            int hits = 0;
            for (int j = 0; j < langs.Count && j < v.Length; j++)
            {
                if (j == en || j == uk || langs[j] == null || string.IsNullOrEmpty(v[j])) continue;
                string stem = Stem(langs[j]);
                if (stem != null && v[j].Trim().StartsWith(stem, StringComparison.OrdinalIgnoreCase) && ++hits >= 2) return true;
            }
            return false;
        }

        static string Stem(I2Lang l)
        {
            string code = Plugin.Base(l.Code), name = Plugin.Base(l.Name);
            for (int i = 0; i + 2 < Natives.Length; i += 3) if (code == Natives[i] || name == Natives[i + 1]) return Natives[i + 2];
            return null;
        }

        static string Raw(FieldInfo f) { return f != null ? f.GetValue(null) as string : null; }

        public override string Current
        {
            get
            {
                if (!looked)
                {
                    looked = true;
                    const BindingFlags any = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
                    curName = typeof(I2LM).GetField("mCurrentLanguage", any);
                    curCode = typeof(I2LM).GetField("mLanguageCode", any);
                }
                string name, code;
                if (curName != null) { name = Raw(curName); code = Raw(curCode); }
                else if (sources > 0) { name = I2LM.CurrentLanguage; code = I2LM.CurrentLanguageCode; }   // I2 is up by now
                else return null;
                if (string.IsNullOrEmpty(name)) return null;
                if (name == UkName) return Host.Uk;
                return string.IsNullOrEmpty(code) ? name : code;
            }
        }

        /// <summary>The I2 name of a language code (or of a name: a language without a code is known by its name).</summary>
        string NameOf(string code)
        {
            if (string.IsNullOrEmpty(code)) return null;
            if (Plugin.Same(code, Host.Uk)) return sources > 0 ? UkName : null;
            foreach (I2Src s in I2LM.Sources)
            {
                if (s == null || s.mLanguages == null) continue;
                foreach (I2Lang l in s.mLanguages) if (l != null && (Plugin.Same(l.Code, code) || Plugin.Same(l.Name, code))) return l.Name;
            }
            return null;
        }

        public override string SourceCode
        {
            get
            {
                foreach (I2Src s in I2LM.Sources)
                {
                    if (s == null || s.mLanguages == null) continue;
                    foreach (I2Lang l in s.mLanguages)
                        if (l != null && (Plugin.LangIs(l.Code, Host.Data.Source) || Plugin.LangIs(l.Name, Host.Data.Source))) return string.IsNullOrEmpty(l.Code) ? l.Name : l.Code;
                }
                return null;
            }
        }

        public override bool Has(string code) { return NameOf(code) != null; }

        public override bool Select(string code)
        {
            string name = NameOf(code);
            if (name == null) return false;
            I2LM.CurrentLanguage = name;
            I2LM.LocalizeAll(true);
            return true;
        }
    }
#endif

#if LF_DS
    /// <summary>Pixel Crushers Dialogue System. Every Dialogue Database loaded (the asset and its runtime copy - the
    /// master database shares their entries) gets our language's fields next to its own localized ones: Dialogue Text ->
    /// "&lt;uk&gt;", Menu Text -> "Menu Text &lt;uk&gt;", an actor's Display Name (or Name), an item's / quest's fields ->
    /// "&lt;Field&gt; &lt;uk&gt;" - keyed as LocaForge extracted them ("conv:entry", "conv:entry:menu", "actor:id",
    /// "item:id:Field"); every Text Table loaded gets the language too (its fields by name) and, where the table labels its
    /// languages ("Language_French": While the Iron's Hot's menu), "Language_&lt;uk&gt;" = the native name. A line we have no
    /// translation for gets the English the game shows - never empty. Our language is "uk", or "Ukrainian" in a game
    /// that names its languages ("French", "German"). The selected language (Localization.language) is polled.</summary>
    internal sealed class DsAdapter : Adapter
    {
        const string Actors = "Dialogue System: actors";        // LocaForge's one group for every database's actor names
        const string DefaultId = "-";                           // DS's default language (""): a code the memory can keep
        const string LocType = "CustomFieldType_Localization";
        static readonly string[] ItemFields = { "Display Name", "Description", "Success Description", "Failure Description" };
        static readonly string[] Named = { "english", "french", "german", "spanish", "italian", "portuguese", "polish",
            "japanese", "korean", "chinese", "turkish", "dutch", "swedish", "default" };
        readonly Dictionary<string, Dictionary<string, string>> groups;
        readonly List<UnityEngine.Object> done = new List<UnityEngine.Object>();
        // an entry's / actor's / item's field list, once: the master database shares them with the database it was built
        // from (under another name) - filled from the named one first, never overwritten with English after
        readonly Dictionary<object, bool> seen = new Dictionary<object, bool>();
        string ukId, last;
        float scanAt;
        bool any, rescan;

        public DsAdapter(Plugin host) : base(host)
        {
            if (!host.Data.Systems.TryGetValue("ds", out groups)) groups = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
        }

        public override string Name { get { return "Dialogue System"; } }

        public override bool Init()
        {
            if (!DS.DialogueManager.hasInstance || Time.realtimeSinceStartup < scanAt) return false;
            scanAt = Time.realtimeSinceStartup + 0.5f;           // FindObjectsOfTypeAll isn't cheap: twice a second until ready
            Scan();
            return !Failed && any;
        }

        public override void OnScene() { rescan = true; scanAt = Time.realtimeSinceStartup + 0.5f; }

        public override void Tick()
        {
            if (rescan && Time.realtimeSinceStartup >= scanAt) { rescan = false; Scan(); }
            string cur = Current;
            if (cur == null || cur == last) return;
            bool first = last == null;
            last = cur;
            if (!first) Changed(cur);
        }

        static string Clean(string name)
        {
            if (name == null) return "";
            return name.EndsWith("(Clone)", StringComparison.Ordinal) ? name.Substring(0, name.Length - 7).TrimEnd() : name;
        }

        void Scan()
        {
            if (Failed) return;
            PcTextTable[] tables = Resources.FindObjectsOfTypeAll<PcTextTable>();
            DS.DialogueDatabase[] dbs = Resources.FindObjectsOfTypeAll<DS.DialogueDatabase>();
            if (ukId == null)
            {
                if (tables.Length == 0 && dbs.Length == 0) return;
                ukId = NamesLanguages(tables, dbs) ? "Ukrainian" : Host.Uk;
                foreach (PcTextTable t in tables)
                    if (t != null && (t.HasLanguage(Host.Uk) || t.HasLanguage("Ukrainian") || t.HasLanguage(Host.Data.Native)))
                    {
                        Plugin.Log.LogWarning("LocaForge.Locale: the game has its own Ukrainian (text table '" + t.name + "') - LocaForge's lines stay out");
                        Failed = true;
                        return;
                    }
                Plugin.Log.LogInfo("LocaForge.Locale: Dialogue System - our language is '" + ukId + "'");
            }
            bool filled = false;
            foreach (PcTextTable t in tables) if (t != null && !done.Contains(t)) { done.Add(t); if (FillTable(t)) filled = true; }
            for (int pass = 0; pass < 2; pass++)                 // the databases our groups name first (see `seen`)
                foreach (DS.DialogueDatabase d in dbs)
                    if (d != null && !done.Contains(d) && groups.ContainsKey(Clean(d.name)) == (pass == 0)) { done.Add(d); if (FillDb(d)) filled = true; }
            if (!filled) return;
            any = true;
            if (Plugin.Same(Current, Host.Uk)) DS.DialogueManager.SetLanguage(ukId);   // texts that came late show at once
        }

        /// <summary>The game names its languages ("French") rather than coding them ("fr") - in a text table or a database's fields.</summary>
        static bool NamesLanguages(PcTextTable[] tables, DS.DialogueDatabase[] dbs)
        {
            foreach (PcTextTable t in tables)
                if (t != null) foreach (string l in t.GetLanguageNames()) if (Array.IndexOf(Named, Plugin.Base(l)) >= 0 && Plugin.Base(l) != "default") return true;
            foreach (DS.DialogueDatabase d in dbs)
            {
                if (d == null || d.conversations == null) continue;
                foreach (DS.Conversation c in d.conversations)
                {
                    if (c == null || c.dialogueEntries == null) continue;
                    foreach (DS.DialogueEntry e in c.dialogueEntries)
                    {
                        if (e == null || e.fields == null) continue;
                        foreach (DS.Field f in e.fields) if (f != null && f.typeString == LocType && f.title != null && f.title.IndexOf(' ') < 0) return Array.IndexOf(Named, Plugin.Base(f.title)) >= 0;
                    }
                }
            }
            return false;
        }

        bool FillTable(PcTextTable t)
        {
            if (t.HasLanguage(ukId)) { Plugin.Log.LogWarning("LocaForge.Locale: text table '" + t.name + "' has its own '" + ukId + "' - left as it is"); return false; }
            Dictionary<string, string> ours;
            groups.TryGetValue(Clean(t.name), out ours);
            string[] langs = t.GetLanguageNames();
            int src = 0;                                         // "Default" (0) is the base text; an English column wins
            foreach (string l in langs) if (Plugin.LangIs(l, Host.Data.Source)) { src = t.GetLanguageID(l); break; }
            t.AddLanguage(ukId);
            int uk = t.GetLanguageID(ukId), n = 0, mine = 0;
            bool labels = false;
            foreach (string f in t.GetFieldNames())
            {
                if (f == null) continue;
                if (!labels && f.StartsWith("Language_", StringComparison.Ordinal)) foreach (string l in langs) if (f == "Language_" + l) labels = true;
                string text;
                if (ours != null && ours.TryGetValue(f, out text) && !string.IsNullOrEmpty(text)) mine++;
                else
                {
                    text = t.GetFieldTextForLanguage(f, src);
                    if (string.IsNullOrEmpty(text) && src != 0) text = t.GetFieldTextForLanguage(f, 0);
                }
                if (!string.IsNullOrEmpty(text)) { t.SetFieldTextForLanguage(f, uk, text); n++; }
            }
            if (labels)                                          // the menu's label of our language, in every language
            {
                string key = "Language_" + ukId;
                if (!t.HasField(key)) t.AddField(key);
                t.SetFieldTextForLanguage(key, 0, Host.Data.Native);
                foreach (int id in t.GetLanguageIDs()) t.SetFieldTextForLanguage(key, id, Host.Data.Native);
            }
            Plugin.Log.LogInfo("LocaForge.Locale: text table '" + t.name + "': " + n + " fields, " + mine + " in Ukrainian"
                + (ours == null ? " (none of ours)" : "") + (labels ? ", its menu label 'Language_" + ukId + "'" : ""));
            return true;
        }

        bool FillDb(DS.DialogueDatabase db)
        {
            Dictionary<string, string> ours, actors;
            groups.TryGetValue(Clean(db.name), out ours);
            groups.TryGetValue(Actors, out actors);
            string src;
            if (!Twin(db, out src)) { Plugin.Log.LogWarning("LocaForge.Locale: database '" + db.name + "' has its own '" + ukId + "' fields - left as it is"); return false; }
            int n = 0, mine = 0;
            if (db.conversations != null) foreach (DS.Conversation c in db.conversations)
            {
                if (c == null || c.dialogueEntries == null) continue;
                foreach (DS.DialogueEntry e in c.dialogueEntries)
                {
                    if (e == null || e.fields == null || !First(e.fields)) continue;
                    string key = c.id + ":" + e.id;
                    Put(e.fields, "Dialogue Text", ukId, src, ours, key, ref n, ref mine);
                    Put(e.fields, "Menu Text", "Menu Text " + ukId, src, ours, key + ":menu", ref n, ref mine);
                }
            }
            if (db.actors != null) foreach (DS.Actor a in db.actors)
            {
                if (a == null || a.fields == null || !First(a.fields)) continue;
                string b = Plugin.HasLetter(DS.Field.LookupValue(a.fields, "Display Name")) ? "Display Name" : "Name";
                Put(a.fields, b, b + " " + ukId, src, actors, "actor:" + a.id, ref n, ref mine);
            }
            if (db.items != null) foreach (DS.Item it in db.items)
            {
                if (it == null || it.fields == null || !First(it.fields)) continue;
                var titles = new List<string>(ItemFields);
                foreach (DS.Field f in it.fields) if (f != null && IsEntry(f.title)) titles.Add(f.title);
                foreach (string b in titles) Put(it.fields, b, b + " " + ukId, src, ours, "item:" + it.id + ":" + b, ref n, ref mine);
            }
            Plugin.Log.LogInfo("LocaForge.Locale: database '" + db.name + "': " + n + " fields, " + mine + " in Ukrainian" + (ours == null && actors == null ? " (none of ours)" : ""));
            return n > 0;
        }

        bool First(object fields)
        {
            if (seen.ContainsKey(fields)) return false;
            seen[fields] = true;
            return true;
        }

        static bool IsEntry(string title)                        // a quest's "Entry 3"
        {
            if (title == null || !title.StartsWith("Entry ", StringComparison.Ordinal) || title.Length == 6) return false;
            for (int i = 6; i < title.Length; i++) if (title[i] < '0' || title[i] > '9') return false;
            return true;
        }

        /// <summary>The English localized field the database fills (Bo: "en-US" maintained next to the base text) - the
        /// extractor's source - or null (the base field); false when the database has our language's fields of its own.</summary>
        bool Twin(DS.DialogueDatabase db, out string src)
        {
            src = null;
            var counts = new Dictionary<string, int>(StringComparer.Ordinal);
            if (db.conversations == null) return true;
            foreach (DS.Conversation c in db.conversations)
            {
                if (c == null || c.dialogueEntries == null) continue;
                foreach (DS.DialogueEntry e in c.dialogueEntries)
                {
                    if (e == null || e.fields == null || seen.ContainsKey(e.fields)) continue;   // ours already
                    foreach (DS.Field f in e.fields)
                    {
                        if (f == null || f.typeString != LocType || f.title == null || f.title.IndexOf(' ') >= 0) continue;
                        if (f.title == ukId || Plugin.LangIs(f.title, Host.Uk)) return false;
                        if (Plugin.LangIs(f.title, Host.Data.Source) && Plugin.HasLetter(f.value)) { int k; counts.TryGetValue(f.title, out k); counts[f.title] = k + 1; }
                    }
                }
            }
            int best = 0;
            foreach (var kv in counts) if (kv.Value > best) { best = kv.Value; src = kv.Key; }
            return true;
        }

        void Put(List<DS.Field> fields, string baseTitle, string ukTitle, string src, Dictionary<string, string> ours, string key, ref int n, ref int mine)
        {
            string english = src != null ? DS.Field.LookupValue(fields, baseTitle == "Dialogue Text" ? src : baseTitle + " " + src) : null;
            if (string.IsNullOrEmpty(english)) english = DS.Field.LookupValue(fields, baseTitle);
            if (!Plugin.HasLetter(english)) return;              // nothing the game shows here
            string text;
            if (ours != null && ours.TryGetValue(key, out text) && !string.IsNullOrEmpty(text)) mine++;
            else text = english;
            DS.Field.SetValue(fields, ukTitle, text, DS.FieldType.Localization);
            n++;
        }

        public override string Current
        {
            get
            {
                if (ukId == null) return null;
                string l = DS.Localization.language;
                if (string.IsNullOrEmpty(l)) return DefaultId;
                return l == ukId ? Host.Uk : l;
            }
        }

        public override string SourceCode { get { return DefaultId; } }

        public override bool Has(string code) { return ukId != null && !string.IsNullOrEmpty(code); }

        public override bool Select(string code)
        {
            if (ukId == null || string.IsNullOrEmpty(code)) return false;
            DS.DialogueManager.SetLanguage(Plugin.Same(code, Host.Uk) ? ukId : code == DefaultId ? "" : code);
            return true;
        }
    }
#endif

#if LF_TC
    /// <summary>Team Cherry's own localization (Hollow Knight: Silksong - TeamCherry.Localization.dll, read from its IL
    /// 2026-12-11). The static Language keeps the available languages (_availableLanguages: every LanguageCode whose
    /// TextAsset "Languages/&lt;CODE&gt;_General" exists), the current one, and the current language's sheets (37 in English) - each
    /// loaded by GetLanguageFileContents(sheet) (the TextAsset decrypted) and parsed by DoSwitch with an XmlReader (each
    /// "entry": its first attribute = the key, its content trimmed, then StringExtensions.UnescapeXml - a second pass).
    /// The game's code UK (189) is in its enum but has no sheets. Harmony, all on Language's own static methods except
    /// the last three (Assembly-CSharp, by name):
    ///   - HasLanguageFile postfix: "UK" has its files -> LoadAvailableLanguages lists UK (its postfix checks it, and adds
    ///     it to the list itself when the first hook didn't take; a list the game made before the hooks is made again -
    ///     LoadAvailableLanguages is public);
    ///   - GetLanguageFileContents prefix, while UK is current: the game's English sheet with our lines in it (TcSheets);
    ///     a key we have no line for keeps its English, so nothing shows the game's "#!#key#!#";
    ///   - RestoreLanguageSelection postfix: while the plugin's memory says Ukrainian, the game's own restore of its saved
    ///     language answers "UK" - the game starts in Ukrainian, and its later restores (UIManager.LoadGameSettings) keep it;
    ///   - the saved language is English (the author's decision 2): OnSwitchedLanguage (it writes "M2H_lastLanguage") is
    ///     given the source language instead of UK, GameSettings.SaveGameOptionsSettings ("GameLang") the same for the save
    ///     only - so the game without LocaForge starts in English; the plugin's own memory (state.txt) keeps Ukrainian;
    ///   - MenuLanguageSetting.RefreshAvailableLanguages postfix: the option row's static lists get UK (the row lists the
    ///     whole GlobalEnums.SupportedLanguages enum, which has no UK; it casts the number to LanguageCode, so 189 works);
    ///     its label is the current sheet's LANG_CURRENT - the native name in ours.
    /// The selected language is polled (Language.CurrentLanguage). Language's static constructor (the list, then the
    /// restore of the saved language) ran at the plugin's first patch of one of its methods (Player.log; Harmony has the
    /// original compiled, and Mono initializes its class then, it seems) - so before the other hooks: right after them the
    /// plugin makes both again (Restart, DEF-254), still in its Awake, before the game's first scene.</summary>
    internal sealed class TcAdapter : Adapter
    {
        static TcAdapter current;                                  // the Harmony callbacks' way back to the adapter
        static FieldInfo availableField, menuLangs, menuOptions, menuMap, optionsLanguage;
        static MethodInfo gmInstance, gmRefresh;
        readonly Dictionary<string, Dictionary<string, string>> sheets;      // sheet -> key -> our line
        readonly Dictionary<string, string> built = new Dictionary<string, string>(StringComparer.Ordinal);   // sheet -> the XML served
        readonly int lines;
        TcCode uk, source;
        string ukName, last;
        bool listed, available, ownUk, relisted, restoreHooked, saidSave, saidMenu, saidReady, saidRefresh;

        public TcAdapter(Plugin host) : base(host)
        {
            if (!host.Data.Systems.TryGetValue("tc", out sheets)) sheets = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
            foreach (var s in sheets) lines += s.Value.Count;
        }

        public override string Name { get { return "Team Cherry Localization"; } }

        /// <summary>The game's LanguageCode of a code of ours ("uk" -> UK, "en" -> EN, "zh-TW" -> ZH_TW); false for none.</summary>
        static bool Parse(string s, out TcCode code)
        {
            code = TcCode.N;
            if (string.IsNullOrEmpty(s)) return false;
            string n = s.Trim().Replace('-', '_').ToUpperInvariant();
            try
            {
                if (!Enum.IsDefined(typeof(TcCode), n)) return false;
                code = (TcCode)Enum.Parse(typeof(TcCode), n);
            }
            catch (Exception) { return false; }
            return code != TcCode.N;
        }

        /// <summary>The hooks, in the plugin's Awake - before the game's first scene. The sheets' hook first: without it
        /// Ukrainian would be "#!#key#!#" everywhere, so nothing else is hooked then. Then the game's static setup of
        /// Language once more (Restart): the first patch of a Language method ran it already, before the other hooks.</summary>
        public override void Early()
        {
            current = this;
            if (!Parse(Host.Uk, out uk) || !Parse(Host.Data.Source, out source))
            {
                Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the data file's languages ('" + Host.Uk + "', '" + Host.Data.Source + "') are not the game's language codes - Ukrainian stays out");
                Failed = true;
                return;
            }
            ukName = uk.ToString();
            var h = new HarmonyLib.Harmony(Plugin.Id + ".tc");
            var missing = new List<string>();
            const BindingFlags st = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
            const BindingFlags inst = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
            Type lang = typeof(TcLang);
            if (!Hook(h, lang.GetMethod("GetLanguageFileContents", st, null, new Type[] { typeof(string) }, null), "BeforeSheet", null, "the sheets (GetLanguageFileContents)", missing))
            {
                Plugin.Log.LogError("LocaForge.Locale: Team Cherry: not hooked - " + Plugin.Join(missing, 5) + " - Ukrainian stays out");
                Failed = true;
                return;
            }
            availableField = lang.GetField("_availableLanguages", st);
            bool files = Hook(h, lang.GetMethod("HasLanguageFile", st, null, new Type[] { typeof(string), typeof(string) }, null), null, "AfterHasFile", "the language files (HasLanguageFile)", missing);
            bool list = Hook(h, lang.GetMethod("LoadAvailableLanguages", st, null, Type.EmptyTypes, null), null, "AfterList", "the language list (LoadAvailableLanguages)", missing);
            if (!list || (!files && availableField == null))
            {
                Plugin.Log.LogError("LocaForge.Locale: Team Cherry: not hooked - " + Plugin.Join(missing, 5) + " - Ukrainian can't be listed, it stays out");
                Failed = true;
                return;
            }
            restoreHooked = Hook(h, lang.GetMethod("RestoreLanguageSelection", st, null, Type.EmptyTypes, null), null, "AfterRestore", "the restore of the saved language (RestoreLanguageSelection)", missing);
            int saves = 0;
            bool gameSave = false;
            foreach (MethodInfo m in SaveMethods())
            {
                if (!Hook(h, m, "BeforeSaveLanguage", null, "the saved language (" + m.DeclaringType.FullName + ".OnSwitchedLanguage)", missing)) continue;
                saves++;
                if (m.DeclaringType.Assembly != lang.Assembly) gameSave = true;     // the game's own settings class
            }
            if (!gameSave) missing.Add("the saved language (the game's own LocalizationProjectSettings.OnSwitchedLanguage)");
            Type gs = Type.GetType("GameSettings, Assembly-CSharp", false);
            optionsLanguage = gs != null ? gs.GetField("gameLanguage", inst) : null;
            bool options = optionsLanguage != null
                && Hook(h, gs.GetMethod("SaveGameOptionsSettings", inst, null, Type.EmptyTypes, null), "BeforeSaveOptions", "AfterSaveOptions", "the options' save (GameSettings.SaveGameOptionsSettings)", missing);
            if (optionsLanguage == null) missing.Add("the options' language (GameSettings.gameLanguage)");
            Type menu = Type.GetType("UnityEngine.UI.MenuLanguageSetting, Assembly-CSharp", false);
            if (menu != null)
            {
                menuLangs = menu.GetField("langs", st);
                menuOptions = menu.GetField("optionList", st);
                menuMap = menu.GetField("languageCodeToSupportedLanguages", st);
            }
            bool lists = menuLangs != null && menuLangs.FieldType.IsArray && menuOptions != null && menuMap != null;
            bool row = lists && Hook(h, menu.GetMethod("RefreshAvailableLanguages", st, null, Type.EmptyTypes, null), null, "AfterMenuList", "the language menu (MenuLanguageSetting.RefreshAvailableLanguages)", missing);
            if (!lists) missing.Add("the language menu (MenuLanguageSetting's langs / optionList / languageCodeToSupportedLanguages)");
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: hooked - the sheets" + (files ? ", the language files" : "") + ", the language list"
                + (restoreHooked ? ", the restore" : "") + (saves > 0 ? ", the saved language (" + saves + ")" : "") + (options ? ", the options' save" : "") + (row ? ", the language menu" : "")
                + "; " + lines + " of our lines in " + sheets.Count + " sheets");
            if (missing.Count > 0) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry: not hooked - " + Plugin.Join(missing, 10));
            if (!gameSave || !options) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry: the game may save Ukrainian as its language - without LocaForge it then logs an error and starts in the system language or English (its own fallback)");
            if (!restoreHooked) Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game restores its saved language (English) at the start - the plugin selects Ukrainian after it");
            if (!row) Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: no Ukrainian in the game's language menu - the hotkey switches to it");
            // the letters the game's fonts lack (TcFonts): its own failures are logged and cost only letters
            try { TcFonts.Hook(h, uk, Host.Dir, delegate { return !Failed && !ownUk; }); }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry fonts: " + e); }
            // a Ukrainian text too wide for the screen gets a smaller font (TcFit): its failures cost only that
            try { TcFit.Hook(h, delegate { return !Failed && !ownUk; }); }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry fit: " + e); }
            // our letters' fallback materials released a frame later (TcRelease, DEF-264): its failures cost only that
            try { TcRelease.Hook(h, delegate { return !Failed && !ownUk; }); }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry release: " + e); }
            // the look's weight on the Cyrillic glyphs' materials (TcWeight): its failures cost only the weight
            try { TcWeight.Hook(h); }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry weight: " + e); }
            Restart();
        }

        /// <summary>The game's own static setup of Language made again right after the hooks, at the moment it ran
        /// (DEF-254). Harmony's first patch of a Language method (the sheets' hook) ran its static constructor - Player.log
        /// of 2026-12-11 has "Discovered supported languages" without UK and "Restored language code 'EN'" between the
        /// plugin's "the look read" and "hooked" lines (Harmony has the original compiled; Mono initializes the class
        /// then, it seems). The
        /// list is made again now (UK on it: the files' hook is in) - the game's public LoadAvailableLanguages, nothing
        /// saved - and, while the plugin's memory says Ukrainian, the game's own LoadLanguage() (its restore answered by
        /// AfterRestore: UK; the save gets English, decision 2). So the game's first scene starts in Ukrainian: its
        /// texts set once at their Start (Pre_Menu_Intro's SetTextMeshProGameText - the autosave warning, General /
        /// SAVE_WARNING) read Ukrainian. Before, the list waited 10 s ("never touch Language before the game" - but
        /// the patch had touched it) and the warning was set in English.</summary>
        void Restart()
        {
            if (Failed) return;
            try
            {
                if (!listed) TcLang.GetLanguages();                    // its static constructor, had it not run: it lists with the hooks
                if (!listed && !relisted)
                {
                    relisted = true;
                    Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game's language list was made before the plugin's hooks (Language's static constructor ran at the first patch) - made again at once");
                    TcLang.LoadAvailableLanguages();
                }
                if (Failed || !listed || !available || !restoreHooked || !Host.RememberedUk) return;
                TcCode now = TcLang.CurrentLanguage();
                if (now == uk) return;
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game restored its saved language '" + now + "' before the plugin's hooks - restored again, before the first scene (the plugin's memory says Ukrainian)");
                TcLang.LoadLanguage();
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game's language at the start '" + TcLang.CurrentLanguage() + "'");
            }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the language list / restore at the start: " + e); }
        }

        static bool Hook(HarmonyLib.Harmony h, MethodInfo target, string prefix, string postfix, string what, List<string> missing)
        {
            if (target == null) { missing.Add(what + ": not found"); return false; }
            try { h.Patch(target, Patch(prefix), Patch(postfix)); return true; }
            catch (Exception e) { missing.Add(what + ": " + e.Message); return false; }
        }

        static HarmonyLib.HarmonyMethod Patch(string name)
        {
            return name == null ? null : new HarmonyLib.HarmonyMethod(typeof(TcAdapter).GetMethod(name, BindingFlags.NonPublic | BindingFlags.Static));
        }

        /// <summary>Where the game writes "M2H_lastLanguage": OnSwitchedLanguage as declared by the game's own
        /// LocalizationProjectSettings (Assembly-CSharp - the asset Resources loads), by the library's default and by their
        /// base - each one with a body. Patched where declared, not through the static facade (12 bytes of IL: Mono may
        /// inline it into DoSwitch, past any patch).</summary>
        static List<MethodInfo> SaveMethods()
        {
            var types = new List<Type> { typeof(TcSettings) };
            Type t = typeof(TcSettings).Assembly.GetType("TeamCherry.Localization.LocalizationProjectSettingsDefault", false);
            if (t != null) types.Add(t);
            t = Type.GetType("LocalizationProjectSettings, Assembly-CSharp", false);
            if (t != null && typeof(TcSettings).IsAssignableFrom(t)) types.Add(t);
            var found = new List<MethodInfo>();
            foreach (Type x in types)
            {
                MethodInfo m = x.GetMethod("OnSwitchedLanguage", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.DeclaredOnly, null, new Type[] { typeof(TcCode) }, null);
                if (m != null && !m.IsAbstract) found.Add(m);
            }
            return found;
        }

        // ---- the language list ----
        static void AfterHasFile(string __0, ref bool __result)
        {
            TcAdapter a = current;
            if (a == null || a.ukName == null || __0 != a.ukName) return;
            if (__result) { a.ownUk = true; return; }              // the game ships Ukrainian sheets: its own language
            __result = true;
        }

        static void AfterList()
        {
            TcAdapter a = current;
            if (a == null || a.ukName == null) return;
            try { a.Listed(); }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the language list: " + e); }
        }

        /// <summary>The game made its language list with the hooks in place: UK must be on it (added to the list itself
        /// when the files' hook didn't take). The game's own Ukrainian -> ours stays out.</summary>
        void Listed()
        {
            listed = true;
            if (ownUk)
            {
                if (!Failed) Plugin.Log.LogWarning("LocaForge.Locale: the game has its own Ukrainian ('" + ukName + "' sheets) - LocaForge's lines stay out");
                Failed = true;
                return;
            }
            var list = availableField != null ? availableField.GetValue(null) as List<string> : null;
            bool added = false;
            if (list != null && !list.Contains(ukName)) { list.Add(ukName); added = true; }
            string[] all = TcLang.GetLanguages();
            available = Array.IndexOf(all, ukName) >= 0;
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game's languages: " + string.Join(", ", all)
                + (added ? " ('" + ukName + "' put on the list by the plugin: the language files' hook didn't take)" : "")
                + (available ? "" : " - no '" + ukName + "': Ukrainian can't be selected"));
        }

        /// <summary>The game's language list made again with the hooks in place: its static constructor ran before them
        /// (Restart does it in Early; this is the fallback - the game's own restore, the first frame). Once.</summary>
        void Relist(string why)
        {
            if (!listed) TcLang.GetLanguages();                    // the static constructor, if it hasn't run: it lists with the hooks
            if ((listed && available) || relisted) return;
            relisted = true;
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game's language list was made before the plugin's hooks - made again (" + why + ")");
            TcLang.LoadAvailableLanguages();
        }

        // ---- the restore of the saved language ----
        static void AfterRestore(ref string __result)
        {
            TcAdapter a = current;
            if (a == null || a.Failed || a.ownUk || a.ukName == null) return;
            try
            {
                if (!a.Host.RememberedUk) return;
                if (!a.available) a.Relist("the game restores its saved language");
                if (!a.available || a.Failed || Plugin.Same(__result, a.ukName)) return;
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game restores its saved language '" + __result + "' - the plugin's memory says Ukrainian: '"
                    + a.ukName + "' (the game still saves '" + a.source + "')");
                __result = a.ukName;
            }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the restore: " + e); }
        }

        // ---- the sheets ----
        static bool BeforeSheet(string __0, ref string __result)
        {
            TcAdapter a = current;
            if (a == null || a.ukName == null || a.ownUk || __0 == null) return true;
            try
            {
                if (TcLang.CurrentLanguage() != a.uk) return true;
                __result = a.Sheet(__0);
                return false;
            }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the sheet '" + __0 + "': " + e); return true; }
        }

        /// <summary>A sheet for Ukrainian, built once: the English sheet with our lines in it (TcSheets.Merge); a sheet
        /// that can't be built is served in English, a sheet the game has no English of is empty (as the game's own).</summary>
        string Sheet(string title)
        {
            string xml;
            if (built.TryGetValue(title, out xml)) return xml;
            Dictionary<string, string> ours;
            sheets.TryGetValue(title, out ours);
            string english = English(title);
            if (english == null)
            {
                xml = "";
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: sheet '" + title + "': no English sheet in the game" + (ours != null ? " - our " + ours.Count + " lines left out" : ""));
            }
            else
            {
                try
                {
                    int n, mine, gone;
                    xml = TcSheets.Merge(english, ours, Host.Data.Native, out n, out mine, out gone);
                    Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: sheet '" + title + "': " + n + " entries, " + mine + " in Ukrainian"
                        + (gone > 0 ? ", " + gone + " of our lines are no longer in the game" : ""));
                }
                catch (Exception e) { xml = english; Plugin.Log.LogError("LocaForge.Locale: Team Cherry: sheet '" + title + "' could not be built - served in English: " + e); }
            }
            built[title] = xml;
            return xml;
        }

        /// <summary>The game's English sheet as the game reads it: the TextAsset "Languages/EN_&lt;sheet&gt;" through its own
        /// Encryption.Decrypt. null when there is none.</summary>
        string English(string title)
        {
            var asset = Resources.Load("Languages/" + source + "_" + title, typeof(TextAsset)) as TextAsset;
            if (asset == null) return null;
            string xml = TeamCherry.SharedUtils.Encryption.Decrypt(asset.text);
            return string.IsNullOrEmpty(xml) ? null : xml;
        }

        // ---- the saved language: English (decision 2) ----
        static void BeforeSaveLanguage(ref TcCode __0)
        {
            TcAdapter a = current;
            if (a == null || a.ukName == null || a.ownUk || __0 != a.uk) return;
            __0 = a.source;
            if (a.saidSave) return;
            a.saidSave = true;
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the game saves its language as '" + a.source + "' while Ukrainian is selected (without LocaForge it starts in English; the plugin remembers Ukrainian)");
        }

        static void BeforeSaveOptions(object __instance, out int __state)
        {
            __state = -1;
            TcAdapter a = current;
            if (a == null || a.ukName == null || a.ownUk || __instance == null || optionsLanguage == null) return;
            try
            {
                if (Convert.ToInt32(optionsLanguage.GetValue(__instance), CultureInfo.InvariantCulture) != (int)a.uk) return;
                optionsLanguage.SetValue(__instance, Enum.ToObject(optionsLanguage.FieldType, (int)a.source));
                __state = (int)a.uk;
            }
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the options' save: " + e); }
        }

        static void AfterSaveOptions(object __instance, int __state)
        {
            if (__state < 0 || __instance == null || optionsLanguage == null) return;
            try { optionsLanguage.SetValue(__instance, Enum.ToObject(optionsLanguage.FieldType, __state)); }   // in memory: as the game had it
            catch (Exception e) { Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the options' save: " + e); }
        }

        // ---- the language menu ----
        static void AfterMenuList()
        {
            TcAdapter a = current;
            if (a == null || a.Failed || a.ownUk || !a.available) return;
            try { a.AddToMenu(); }
            catch (Exception e)
            {
                if (a.saidMenu) return;
                a.saidMenu = true;
                Plugin.Log.LogError("LocaForge.Locale: Team Cherry: the language menu: " + e);
            }
        }

        /// <summary>The option row's static lists, built once from the enum: UK put in by its number (after RU - the enum's
        /// order is by number), its option name (the game's names aren't shown: the label is LANG_CURRENT), and the
        /// LanguageCode -> row entry the row finds the current language by. Asked at every RefreshControls, done once.</summary>
        void AddToMenu()
        {
            var langs = menuLangs.GetValue(null) as Array;
            if (langs == null || langs.Length == 0) return;          // not built: the row hides the option
            Type el = menuLangs.FieldType.GetElementType();
            int ukv = (int)uk, at = langs.Length;
            for (int i = 0; i < langs.Length; i++)
            {
                int v = Convert.ToInt32(langs.GetValue(i), CultureInfo.InvariantCulture);
                if (v == ukv) { at = -1; break; }
                if (v > ukv && at == langs.Length) at = i;
            }
            object entry = Enum.ToObject(el, ukv);
            if (at >= 0)
            {
                Array grown = Array.CreateInstance(el, langs.Length + 1);
                for (int i = 0, j = 0; i < grown.Length; i++) grown.SetValue(i == at ? entry : langs.GetValue(j++), i);
                var names = new string[grown.Length];
                for (int i = 0; i < names.Length; i++) names[i] = i == at ? ukName : grown.GetValue(i).ToString();
                menuLangs.SetValue(null, grown);
                menuOptions.SetValue(null, names);
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: the language menu lists Ukrainian (" + names.Length + " languages" + (at > 0 ? ", after '" + names[at - 1] + "'" : "") + ")");
            }
            var map = menuMap.GetValue(null) as IDictionary;
            if (map != null) map[uk] = entry;
        }

        // ---- the adapter ----
        public override bool Init()
        {
            TcFit.Frame();                                              // the game may start in Ukrainian before this is ready
            TcRelease.Frame();
            if (Failed) return false;
            if (!listed)
            {
                Relist("no list of the game's since the hooks");          // Restart's in Early failed: at once, no wait
                if (!listed) return false;
            }
            if (Failed) return false;
            if (!available)
            {
                Plugin.Log.LogError("LocaForge.Locale: Team Cherry: '" + ukName + "' is not among the game's languages - Ukrainian stays out");
                Failed = true;
                return false;
            }
            TcCode now = TcLang.CurrentLanguage();
            if (now == TcCode.N) return false;                          // no language selected yet
            if (!saidReady)
            {
                saidReady = true;
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: '" + ukName + "' ready - the game's language '" + now + "'");
            }
            return true;
        }

        /// <summary>A scene was loaded: its fonts' materials get the look's weight (TcWeight).</summary>
        public override void OnScene() { TcWeight.Scene(); }

        public override string Waiting
        {
            get
            {
                if (!listed) return "no language list of the game's since the hooks";
                return "the game has not selected a language yet";
            }
        }

        public override void Tick()
        {
            string cur = Current;
            if (cur != null) TcFit.Language(Plugin.Same(cur, Host.Uk));
            TcFit.Frame();
            TcRelease.Frame();
            TcWeight.Frame(cur != null && Plugin.Same(cur, Host.Uk) && !Failed && !ownUk);
            if (cur == null || cur == last) return;
            bool first = last == null;
            last = cur;
            if (!first) Changed(cur);
        }

        public override string Current
        {
            get
            {
                if (!listed) return null;                              // no list with UK yet: not ready
                TcCode c = TcLang.CurrentLanguage();
                if (c == TcCode.N) return null;
                return c == uk ? Host.Uk : c.ToString();
            }
        }

        public override string SourceCode { get { return Has(Host.Data.Source) ? source.ToString() : null; } }

        public override bool Has(string code)
        {
            TcCode c;
            return listed && Parse(code, out c) && Array.IndexOf(TcLang.GetLanguages(), c.ToString()) >= 0;
        }

        /// <summary>As the game's own menu switches (MenuLanguageSetting.UpdateLanguageSetting): SwitchLanguage, then
        /// GameManager.RefreshLocalization.</summary>
        public override bool Select(string code)
        {
            TcCode c;
            if (!Has(code) || !Parse(code, out c)) return false;
            if (!TcLang.SwitchLanguage(c)) return false;
            Refresh();
            return true;
        }

        /// <summary>GameManager.instance.RefreshLocalization() - the texts that hold their string read it again. By name
        /// (Assembly-CSharp); missing -> said once, the switch stands.</summary>
        void Refresh()
        {
            try
            {
                if (gmRefresh == null)
                {
                    Type gm = Type.GetType("GameManager, Assembly-CSharp", false);
                    if (gm != null)
                    {
                        gmInstance = gm.GetMethod("get_instance", BindingFlags.Public | BindingFlags.Static, null, Type.EmptyTypes, null);
                        gmRefresh = gm.GetMethod("RefreshLocalization", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null);
                    }
                    if (gmInstance == null || gmRefresh == null) { gmRefresh = null; throw new MissingMemberException("GameManager.instance / RefreshLocalization"); }
                }
                var o = gmInstance.Invoke(null, null) as UnityEngine.Object;
                if (o != null) gmRefresh.Invoke(o, null);
            }
            catch (Exception e)
            {
                if (!saidRefresh)
                {
                    saidRefresh = true;
                    Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry: the game's texts were not refreshed after the switch (" + e.GetType().Name + ": " + e.Message + ")");
                }
            }
            SetOnceAgain();
        }

        static Type setOnce;
        static MethodInfo setOnceUpdate;
        static bool setOnceLooked, saidSetOnce;

        /// <summary>The texts the game sets once, at their Start (SetTextMeshProGameText - the autosave warning, the
        /// menus' fixed labels): they don't listen to RefreshLocalization, the game's StartManager sets its own again
        /// after a language change at the start (UpdateText). After a switch of the plugin's, every one there is set
        /// again the same way.</summary>
        static void SetOnceAgain()
        {
            try
            {
                if (!setOnceLooked)
                {
                    setOnceLooked = true;
                    setOnce = Type.GetType("SetTextMeshProGameText, Assembly-CSharp", false);
                    setOnceUpdate = setOnce != null ? setOnce.GetMethod("UpdateText", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null) : null;
                    if (setOnceUpdate == null) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry: SetTextMeshProGameText.UpdateText not found - a text the game sets once keeps its language until it is made again");
                }
                if (setOnceUpdate == null) return;
                int n = 0;
                foreach (UnityEngine.Object o in UnityEngine.Object.FindObjectsByType(setOnce, FindObjectsSortMode.None))
                {
                    try { setOnceUpdate.Invoke(o, null); n++; }
                    catch (Exception) { }
                }
                if (n > 0 && !saidSetOnce)
                {
                    saidSetOnce = true;
                    Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry: " + n + " text(s) the game sets once (SetTextMeshProGameText) set again after the switch");
                }
            }
            catch (Exception e) { Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry: the texts the game sets once: " + e.Message); }
        }
    }

    /// <summary>Team Cherry's sheet for Ukrainian, made from the game's English sheet: each entry the extractor read (its
    /// pattern - src/teamcherry/sheets.mjs ENTRY - so a line LocaForge has is exactly an entry found here) keeps its tag
    /// and gets our line as its content; an entry we have no line for keeps its English bytes, so the game shows it as in
    /// English; LANG_CURRENT (the language menu's label of the current language) = the native name. The game reads a sheet
    /// with an XmlReader (one unescape) and then StringExtensions.UnescapeXml (a second: apos, quot, gt, lt, then amp), so
    /// our text is escaped for both - each '&amp;' becomes "&amp;amp;" first (no step of the second pass can match then, and
    /// its last gives the '&amp;' back), then the XML escapes: the game shows our line exactly as written. A character XML
    /// can't hold (a control character, a lone surrogate, U+FFFE / U+FFFF) is left out - the game's XmlReader would throw.
    /// Pure - no Unity: test/separate-locale.test.mjs compiles this class with csc and runs it.</summary>
    internal sealed class TcSheets
    {
        public const string CurrentKey = "LANG_CURRENT";
        static readonly Regex Entry = new Regex("<entry\\s+name\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')\\s*>([\\s\\S]*?)</entry\\s*>", RegexOptions.CultureInvariant);

        /// <summary>english = the English sheet's XML; ours = key -> our line (null: none; "" = a line left blank on purpose -
        /// Silksong's lone "The" of a title card, the author's decision 5 - served EMPTY, never the English); native = the
        /// language's own name. `entries` = the sheet's entries, `mine` = those given our line (a blank one too), `gone` =
        /// our lines whose key the sheet doesn't have (left out).</summary>
        public static string Merge(string english, Dictionary<string, string> ours, string native, out int entries, out int mine, out int gone)
        {
            entries = 0; mine = 0; gone = 0;
            var sb = new StringBuilder(english.Length + english.Length / 4);
            var seen = new Dictionary<string, bool>(StringComparer.Ordinal);
            int at = 0;
            foreach (Match m in Entry.Matches(english))
            {
                entries++;
                string key = Unescape(m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value), text;
                seen[key] = true;
                if (key == CurrentKey && !string.IsNullOrEmpty(native)) text = native;
                else if (ours != null && ours.TryGetValue(key, out text) && text != null) mine++;       // "" = blank on purpose
                else continue;
                Group c = m.Groups[3];
                sb.Append(english, at, c.Index - at).Append(Escape(text));
                at = c.Index + c.Length;
            }
            sb.Append(english, at, english.Length - at);
            if (ours != null) foreach (string k in ours.Keys) if (!seen.ContainsKey(k)) gone++;
            return sb.ToString();
        }

        /// <summary>A line -> an entry's content the game turns back into exactly that line (both of its passes).</summary>
        public static string Escape(string text)
        {
            var sb = new StringBuilder(text.Length + 16);
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (char.IsHighSurrogate(c) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1])) { sb.Append(c).Append(text[++i]); continue; }
                if (char.IsSurrogate(c) || c == (char)0xFFFE || c == (char)0xFFFF || (c < ' ' && c != '\t' && c != '\n' && c != '\r')) continue;
                if (c == '&') sb.Append("&amp;amp;");
                else if (c == '<') sb.Append("&lt;");
                else if (c == '>') sb.Append("&gt;");
                else sb.Append(c);
            }
            return sb.ToString();
        }

        /// <summary>A key's XML escapes as the extractor undoes them (sheets.mjs unescapeXml): the named five and numeric
        /// ones; an unknown or invalid one stays as written.</summary>
        public static string Unescape(string s)
        {
            if (s.IndexOf('&') < 0) return s;
            var sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                int end;
                if (s[i] != '&' || (end = s.IndexOf(';', i + 1)) < 0) { sb.Append(s[i]); continue; }
                string e = s.Substring(i + 1, end - i - 1), r = null;
                if (e == "lt") r = "<";
                else if (e == "gt") r = ">";
                else if (e == "amp") r = "&";
                else if (e == "quot") r = "\"";
                else if (e == "apos") r = "'";
                else if (e.Length > 1 && e[0] == '#')
                {
                    int n;
                    bool hex = e[1] == 'x' || e[1] == 'X';
                    bool ok = hex ? int.TryParse(e.Substring(2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out n)
                        : int.TryParse(e.Substring(1), NumberStyles.None, CultureInfo.InvariantCulture, out n);
                    if (ok && n > 0 && n <= 0x10FFFF && (n < 0xD800 || n > 0xDFFF)) r = char.ConvertFromUtf32(n);
                }
                if (r == null) { sb.Append(s[i]); continue; }
                sb.Append(r);
                i = end;
            }
            return sb.ToString();
        }
    }

    /// <summary>Team Cherry's fonts: the Ukrainian letters the game's fonts lack (read from its IL and its font assets,
    /// 2026-12-11 - logs/silksong/code-study.md, decisions.md -> "The separate locale: Team Cherry's fonts"). Every game
    /// text is old TextMesh Pro (TMProOld, static SDF atlases); the Russian atlases (russian_title = Trajan Pro Bold,
    /// russian_body = Perpetua) have no i yi ye ghe-with-upturn (U+0456 0457 0454 0491, upper case too). Ukrainian gets
    /// what Russian gets - the game's Russian fonts, their font lists and sizes (the Cyrillic letter shapes are borrowed:
    /// the author's call; Russian is never selected) - and next to each Russian font, fonts of ours with the missing letters
    /// (the author's choice of where each comes from):
    ///   - i yi I YI (and the apostrophe U+02BC) = the game's own Latin i i-diaeresis I I-diaeresis (and U+2019) of the same
    ///     family (TrajanPro-Bold SDF / perpetua_tmpro): glyph entries pointing into the game's own atlas, no pixels of ours;
    ///   - titles: Trajan's own ye YE, drawn HERE from the game's own Unity font (TrajanPro-Bold_ru has them, its atlases
    ///     don't) into an atlas that lives only in memory - nothing of the game is in LocaForge or written anywhere; ghe
    ///     GHE from Forum (OFL, fonts/title.lffont);
    ///   - body text: ye YE ghe GHE from EB Garamond (OFL, fonts/body.lffont);
    ///   - a letter the game can't give (its font not loaded, a check failed) comes from the OFL file - said in the log.
    /// Harmony (Assembly-CSharp's classes by name; TMProOld typed - the plugin is compiled against the game's DLL):
    ///   - TextMeshProFontFallback / UnityFontFallback.OnChangedLanguage: UK is given RU's entry (the fallback lists, the UI
    ///     fonts' names) - then ours go into each list after its Russian font, and serif system fonts with the letters
    ///     after the UI fonts' names (UGUI Text can't take a font from a file);
    ///   - ChangeFontByLanguage.SetFont(): under UK the text gets what RU gets - fontRU, its size, its material copy;
    ///   - Language.SwitchLanguage: a switch to or from UK tells the game's FontManager (it applies its lists only when it
    ///     starts) and gives the Russian fonts in memory our letters.</summary>
    internal static class TcFonts
    {
        static TcCode uk, ru;
        static Func<bool> active;
        static string dir;
        static FieldInfo tmpFallbackFont, uiFallbackFont, cfFontRu, cfCopyRu, cfTmpro, cfHandheld, fmInstance;
        static MethodInfo cfScale, cfSetFont, hhUpdate, fmChanged;
        static readonly Family Titles = new Family("titles", "Trajan", "title", "title.lffont", new string[] { "TrajanPro-Bold SDF" }, "TrajanPro-Bold_ru");
        static readonly Family Body = new Family("body text", "Perpetua", "body", "body.lffont", new string[] { "perpetua_tmpro", "Perpetua-SDF" }, null);
        static readonly Family[] Families = { Titles, Body };
        static readonly HashSet<TmpFont> ours = new HashSet<TmpFont>();        // every font asset made here
        static readonly List<TmpFont> supplied = new List<TmpFont>();          // the fonts whose fallback lists have ours
        static readonly HashSet<string> said = new HashSet<string>(StringComparer.Ordinal);
        static bool wasUk;
        /// <summary>System fonts with the Ukrainian letters, after the RU names of a UI (UGUI Text) font: Windows', then
        /// Linux's / Proton's usual serifs.</summary>
        internal static readonly string[] Serifs = { "Times New Roman", "Georgia", "Cambria", "Liberation Serif", "DejaVu Serif", "Noto Serif" };
        // the no-pixel copies: [our letter, the game's glyph] - i yi I YI from the Latin i i-diaeresis I I-diaeresis, the
        // Ukrainian apostrophe U+02BC from the typographic one U+2019
        static readonly int[,] LatinMap = { { 0x456, 0x69 }, { 0x457, 0xEF }, { 0x406, 0x49 }, { 0x407, 0xCF }, { 0x2BC, 0x2019 } };
        internal static readonly int[] Letters = { 0x456, 0x457, 0x406, 0x407, 0x454, 0x404, 0x491, 0x490 };   // i yi I YI ye YE ghe GHE

        public static void Hook(HarmonyLib.Harmony h, TcCode ukCode, string pluginDir, Func<bool> on)
        {
            uk = ukCode;
            active = on;
            dir = Path.Combine(pluginDir ?? "", "fonts");
            ru = Enum.IsDefined(typeof(TcCode), "RU") ? (TcCode)Enum.Parse(typeof(TcCode), "RU") : (TcCode)154;
            const BindingFlags st = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
            const BindingFlags inst = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
            Type[] code = { typeof(TcCode) };
            var done = new List<string>();
            var missing = new List<string>();
            Type tf = Type.GetType("TextMeshProFontFallback, Assembly-CSharp", false);
            tmpFallbackFont = tf != null ? tf.GetField("font", inst) : null;
            if (tmpFallbackFont != null && Hook(h, tf.GetMethod("OnChangedLanguage", inst | BindingFlags.DeclaredOnly, null, code, null), "BeforeFallbacks", "AfterTmpFallbacks", "the TextMesh Pro fallbacks (TextMeshProFontFallback.OnChangedLanguage)", missing))
                done.Add("the TextMesh Pro fallbacks");
            else if (tmpFallbackFont == null) missing.Add("TextMeshProFontFallback.font");
            Type uf = Type.GetType("UnityFontFallback, Assembly-CSharp", false);
            uiFallbackFont = uf != null ? uf.GetField("font", inst) : null;
            if (uiFallbackFont != null && Hook(h, uf.GetMethod("OnChangedLanguage", inst | BindingFlags.DeclaredOnly, null, code, null), "BeforeFallbacks", "AfterUiFallbacks", "the UI fonts' fallbacks (UnityFontFallback.OnChangedLanguage)", missing))
                done.Add("the UI fonts' fallbacks");
            else if (uiFallbackFont == null) missing.Add("UnityFontFallback.font");
            Type cf = Type.GetType("ChangeFontByLanguage, Assembly-CSharp", false);
            if (cf != null)
            {
                cfFontRu = cf.GetField("fontRU", inst);
                cfCopyRu = cf.GetField("copyMaterialSettingsRU", inst);
                cfTmpro = cf.GetField("tmpro", inst);
                cfHandheld = cf.GetField("changeTextFontScaleOnHandHeld", inst);
                cfScale = cf.GetMethod("GetFontScale", inst, null, code, null);
                cfSetFont = cf.GetMethod("SetFont", inst, null, new Type[] { typeof(TmpFont), typeof(bool) }, null);
                if (cfHandheld != null) hhUpdate = cfHandheld.FieldType.GetMethod("DoUpdate", inst, null, Type.EmptyTypes, null);
            }
            if (cfFontRu != null && cfCopyRu != null && cfTmpro != null && cfScale != null && cfSetFont != null)
            {
                if (Hook(h, cf.GetMethod("SetFont", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null), null, "AfterSetFont", "the texts' language fonts (ChangeFontByLanguage.SetFont)", missing))
                    done.Add("the texts' language fonts");
            }
            else missing.Add("ChangeFontByLanguage's fontRU / copyMaterialSettingsRU / tmpro / GetFontScale / SetFont");
            Type fm = Type.GetType("FontManager, Assembly-CSharp", false);
            if (fm != null)
            {
                fmInstance = fm.GetField("instance", st);
                fmChanged = fm.GetMethod("ChangedLanguage", inst, null, code, null);
            }
            if (fmInstance == null || fmChanged == null) missing.Add("FontManager.instance / ChangedLanguage");
            if (Hook(h, typeof(TcLang).GetMethod("SwitchLanguage", st, null, code, null), null, "AfterSwitch", "the language switch (Language.SwitchLanguage)", missing))
                done.Add("the language switch");
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fonts: hooked - " + (done.Count > 0 ? string.Join(", ", done.ToArray()) : "nothing")
                + "; the letters' files in " + dir);
            if (missing.Count > 0) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry fonts: not hooked - " + Plugin.Join(missing, 10)
                + " - some Ukrainian letters (" + Chars(Letters) + ") may show as boxes");
        }

        static bool Hook(HarmonyLib.Harmony h, MethodInfo target, string prefix, string postfix, string what, List<string> missing)
        {
            if (target == null) { missing.Add(what + ": not found"); return false; }
            try { h.Patch(target, Patch(prefix), Patch(postfix)); return true; }
            catch (Exception e) { missing.Add(what + ": " + e.Message); return false; }
        }

        static HarmonyLib.HarmonyMethod Patch(string name)
        {
            return name == null ? null : new HarmonyLib.HarmonyMethod(typeof(TcFonts).GetMethod(name, BindingFlags.NonPublic | BindingFlags.Static));
        }

        static bool On { get { return active != null && active(); } }

        static void Once(string key, string line, bool warn)
        {
            if (!said.Add(key)) return;
            if (warn) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry fonts: " + line);
            else Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fonts: " + line);
        }

        internal static string Chars(IEnumerable<int> ids)
        {
            var sb = new StringBuilder();
            foreach (int id in ids) { if (sb.Length > 0) sb.Append(' '); sb.Append(char.ConvertFromUtf32(id)); }
            return sb.ToString();
        }

        // ---- the hooks ----
        /// <summary>UK is given RU's entry: the original then sets RU's fallback list / UI font names.</summary>
        static void BeforeFallbacks(ref TcCode __0, out bool __state)
        {
            __state = false;
            if (__0 != uk || !On) return;
            __0 = ru;
            __state = true;
        }

        static void AfterTmpFallbacks(object __instance, bool __state)
        {
            if (!__state) return;
            try
            {
                wasUk = true;
                Supply(tmpFallbackFont.GetValue(__instance) as TmpFont);
            }
            catch (Exception e) { Once("tmp-error", "the TextMesh Pro fallbacks: " + e, true); }
        }

        static void AfterUiFallbacks(object __instance, bool __state)
        {
            if (!__state) return;
            try
            {
                var font = uiFallbackFont.GetValue(__instance) as Font;
                if (font == null) return;
                var names = new List<string>(font.fontNames ?? new string[0]);
                foreach (string s in Serifs) if (!names.Contains(s)) names.Add(s);
                font.fontNames = names.ToArray();
                Once("ui:" + font.name, "the UI font '" + font.name + "' looks for its missing letters in: " + string.Join(", ", names.ToArray()), false);
            }
            catch (Exception e) { Once("ui-error", "the UI fonts' fallbacks: " + e, true); }
        }

        /// <summary>Under UK a text with a ChangeFontByLanguage gets RU's: its size (GetFontScale(RU)), fontRU and its
        /// material copy (SetFont(fontRU, copyMaterialSettingsRU)) - the original gave it the default (English) font -
        /// then the hand-held scale again: the game's own RU branch, step for step (a text without a fontRU gets RU's size
        /// and the default font, as under RU).</summary>
        static void AfterSetFont(object __instance)
        {
            if (!On || __instance == null) return;
            try { if (TcLang.CurrentLanguage() == uk) RussianFont(__instance); }
            catch (Exception e) { Once("setfont-error", "ChangeFontByLanguage: " + e, true); }
        }

        // TMProOld's members are named only in helpers like this one, called inside a try: Mono compiles a method at its
        // first call, so a member a game update changed fails there (caught: the letters are lost), not in the game's method
        static void RussianFont(object self)
        {
            var text = cfTmpro.GetValue(self) as TmpText;
            if (text == null) return;
            var font = cfFontRu.GetValue(self) as TmpFont;
            text.fontSize = (float)cfScale.Invoke(self, new object[] { ru });
            cfSetFont.Invoke(self, new object[] { font, cfCopyRu.GetValue(self) });
            if (font != null) Supply(font);
            var hh = cfHandheld != null ? cfHandheld.GetValue(self) as UnityEngine.Object : null;
            if (hh != null && hhUpdate != null) hhUpdate.Invoke(hh, null);
            Once("setfont", "Ukrainian texts get the Russian fonts and sizes (ChangeFontByLanguage)", false);
        }

        /// <summary>A switch to or from UK: the game's FontManager applies its lists only when it starts - it is told the
        /// language now (its own ChangedLanguage, as its Start does); the Russian fonts in memory get our letters.</summary>
        static void AfterSwitch()
        {
            if (!On) return;
            try
            {
                TcCode now = TcLang.CurrentLanguage();
                bool isUk = now == uk;
                TcFit.Language(isUk);                                  // texts are fitted only while it is Ukrainian
                if (!isUk && !wasUk) return;
                object fm = fmInstance != null ? fmInstance.GetValue(null) : null;
                if ((fm as UnityEngine.Object) == null) return;        // no UI yet: its Start applies the lists
                wasUk = isUk;
                if (fmChanged != null) fmChanged.Invoke(fm, new object[] { now });
                if (isUk) SupplyAll();
            }
            catch (Exception e) { Once("switch-error", "the language switch: " + e, true); }
        }

        static void SupplyAll()
        {
            foreach (TmpFont f in Resources.FindObjectsOfTypeAll<TmpFont>()) if (FamilyOf(f) != null) Supply(f);
        }

        // ---- the fallback lists ----
        /// <summary>Our letters into a font's fallback list (TMProOld looks one level deep: a text's font, then its list):
        /// the font's own family's first when it is a Russian font itself, then after each list's first Russian font of a
        /// family. Ours from before are taken out first, so it can run again (a font that came later puts it right).</summary>
        static void Supply(TmpFont font)
        {
            if (font == null || ours.Contains(font) || supplying) return;
            supplying = true;
            try { SupplyOne(font); }
            finally { supplying = false; }
            if (!again) return;
            again = false;                          // a letter drawn on a later try (Redraw): every list gets it now
            Resupply();
        }

        static bool supplying, again;

        static void SupplyOne(TmpFont font)
        {
            if (font.fallbackFontAssets == null) font.fallbackFontAssets = new List<TmpFont>();
            List<TmpFont> list = font.fallbackFontAssets;
            list.RemoveAll(delegate(TmpFont x) { return x != null && ours.Contains(x); });
            Family self = FamilyOf(font);
            if (self != null) list.InsertRange(0, self.Fonts(font));
            foreach (Family f in Families)
            {
                if (f == self) continue;
                int at = list.FindIndex(delegate(TmpFont x) { return FamilyOf(x) == f; });
                if (at >= 0) list.InsertRange(at + 1, f.Fonts(list[at]));
            }
            if (!supplied.Contains(font)) supplied.Add(font);
        }

        /// <summary>Whose letters a font needs: a Russian font (one with Cyrillic) of Trajan (titles) or Perpetua (body) -
        /// by its face name, else by the game's asset name (russian_title..., russian_body...). null for any other.</summary>
        static Family FamilyOf(TmpFont f)
        {
            if (f == null || ours.Contains(f)) return null;
            Dictionary<int, TmpGlyph> d = f.characterDictionary;
            if (d == null || !d.ContainsKey(0x416)) return null;
            string face = f.fontInfo != null ? f.fontInfo.Name ?? "" : "", name = f.name ?? "";
            foreach (Family x in Families) if (face.IndexOf(x.Face, StringComparison.OrdinalIgnoreCase) >= 0) return x;
            if (!name.StartsWith("russian_", StringComparison.OrdinalIgnoreCase)) return null;
            foreach (Family x in Families) if (name.IndexOf(x.AssetWord, StringComparison.OrdinalIgnoreCase) >= 0) return x;
            return null;
        }

        /// <summary>A font that draws Cyrillic for Ukrainian: one of the game's Russian fonts of a family, or one of ours
        /// (TcWeight: its atlas's materials get the look's weight).</summary>
        internal static bool Cyrillic(TmpFont f)
        {
            return f != null && (ours.Contains(f) || FamilyOf(f) != null);
        }

        /// <summary>A family's fonts of ours put back where a newer set (a game letter drawn on a later try) replaced it.</summary>
        static void Resupply()
        {
            foreach (TmpFont f in supplied.ToArray()) if (f != null) Supply(f);
        }

        // ---- making the font assets ----
        sealed class Family
        {
            public readonly string Label, Face, AssetWord, File, GameFont;
            readonly string[] latinNames;
            List<TmpFont> made;                       // ours, in lookup order
            TmpFont template, ofl;
            int drawTries;
            float nextDraw;
            bool drawPending;

            public Family(string label, string face, string assetWord, string file, string[] latin, string gameFont)
            {
                Label = label; Face = face; AssetWord = assetWord; File = file; latinNames = latin; GameFont = gameFont;
            }

            /// <summary>Our fonts for this family, made the first time (the Russian font given, or the family's largest
            /// Russian font in memory, is the template: its face metrics, material, styles). A game letter that couldn't be
            /// drawn yet is tried again (3 times, 5 s apart).</summary>
            public List<TmpFont> Fonts(TmpFont russian)
            {
                if (made == null) Make(russian);
                else if (drawPending && drawTries < 3 && Time.realtimeSinceStartup >= nextDraw) Redraw();
                return made;
            }

            void Make(TmpFont russian)
            {
                made = new List<TmpFont>();
                template = Best(russian);
                var need = new List<int>(Letters);
                var from = new List<string>();
                TmpFont latin = FindLatin();
                if (latin != null)
                {
                    var copied = new List<int>();
                    TmpFont a = Copy(latin, copied);
                    if (a != null)
                    {
                        made.Add(a);
                        need.RemoveAll(delegate(int id) { return copied.Contains(id); });
                        from.Add(Chars(copied) + " = the game's own Latin letters ('" + latin.name + "')");
                    }
                }
                if (GameFont != null)
                {
                    var want = Want(need, new int[] { 0x454, 0x404, 0x456, 0x457, 0x406, 0x407 });
                    string why = "nothing to draw";
                    TmpFont g = want.Count > 0 ? Draw(want, out why) : null;
                    if (g != null)
                    {
                        made.Add(g);
                        need.RemoveAll(delegate(int id) { return g.characterDictionary.ContainsKey(id); });
                        from.Add(Chars(Drawn(g, want)) + " = drawn from the game's font '" + GameFont + "' " + lastDraw);
                    }
                    else if (want.Count > 0)
                    {
                        drawPending = true;
                        drawTries = 1;
                        nextDraw = Time.realtimeSinceStartup + 5f;
                        Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry fonts: " + Label + ": " + Chars(want) + " could not be drawn from the game's font ("
                            + why + ") - the OFL font's are used for now (tried again later)");
                    }
                }
                LfFont file = Load();
                if (file != null && need.Count > 0)
                {
                    ofl = FromFile(file, need);
                    if (ofl != null)
                    {
                        made.Add(ofl);
                        from.Add(Chars(Have(ofl, need)) + " = " + file.Name);
                    }
                }
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fonts: " + Label + " ('" + (template != null ? template.name : "?") + "'): "
                    + (from.Count > 0 ? string.Join("; ", from.ToArray()) : "none of the letters"));
                var still = Missing();
                if (still.Count > 0) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry fonts: " + Label + ": no " + Chars(still) + " - they show as boxes");
            }

            /// <summary>A later try at the game's letters (its font wasn't loaded): drawn now -> put before the OFL font, in
            /// every list once the current Supply is done (TMProOld takes the first font that has a letter).</summary>
            void Redraw()
            {
                drawTries++;
                nextDraw = Time.realtimeSinceStartup + 5f;
                var want = Want(new List<int>(Letters), new int[] { 0x454, 0x404 });
                foreach (TmpFont f in made) want.RemoveAll(delegate(int id) { return f != ofl && f.characterDictionary.ContainsKey(id); });
                string why = "nothing to draw";
                TmpFont g = want.Count > 0 ? Draw(want, out why) : null;
                if (g == null) { if (drawTries >= 3) drawPending = false; return; }
                drawPending = false;
                int at = ofl != null ? made.IndexOf(ofl) : made.Count;
                made.Insert(at < 0 ? made.Count : at, g);
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fonts: " + Label + ": " + Chars(Drawn(g, want)) + " drawn from the game's font '" + GameFont + "' on try " + drawTries + " " + lastDraw);
                again = true;                       // Supply puts it into every list when the one it is in is done
            }

            static List<int> Want(List<int> need, int[] order)
            {
                var w = new List<int>();
                foreach (int id in order) if (need.Contains(id)) w.Add(id);
                return w;
            }

            static List<int> Drawn(TmpFont g, List<int> want)
            {
                return want.FindAll(delegate(int id) { return g.characterDictionary.ContainsKey(id); });
            }

            static List<int> Have(TmpFont f, List<int> ids)
            {
                return ids.FindAll(delegate(int id) { return f.characterDictionary.ContainsKey(id); });
            }

            List<int> Missing()
            {
                var m = new List<int>();
                foreach (int id in Letters)
                {
                    bool has = false;
                    foreach (TmpFont f in made) if (f.characterDictionary.ContainsKey(id)) { has = true; break; }
                    if (!has) m.Add(id);
                }
                return m;
            }

            TmpFont Best(TmpFont given)
            {
                TmpFont best = given;
                foreach (TmpFont f in Resources.FindObjectsOfTypeAll<TmpFont>())
                    if (FamilyOf(f) == this && f.fontInfo != null && f.material != null && (best == null || best.fontInfo == null || f.fontInfo.PointSize > best.fontInfo.PointSize)) best = f;
                return best;
            }

            /// <summary>The family's English (Latin) font asset - by the game's asset names, else by its face name: no
            /// Cyrillic, has the i-diaeresis.</summary>
            TmpFont FindLatin()
            {
                TmpFont[] all = Resources.FindObjectsOfTypeAll<TmpFont>();
                Predicate<TmpFont> latin = delegate(TmpFont f)
                {
                    if (f == null || ours.Contains(f) || f.atlas == null || f.material == null) return false;
                    Dictionary<int, TmpGlyph> d = f.characterDictionary;
                    return d != null && d.ContainsKey(0xEF) && d.ContainsKey(0x69) && !d.ContainsKey(0x416);
                };
                foreach (string n in latinNames) foreach (TmpFont f in all) if (f != null && f.name == n && latin(f)) return f;
                foreach (TmpFont f in all) if (latin(f) && f.fontInfo != null && (f.fontInfo.Name ?? "").IndexOf(Face, StringComparison.OrdinalIgnoreCase) >= 0) return f;
                return null;
            }

            /// <summary>The Latin copies: glyph entries of the game's English font, renumbered (no pixels of ours: the same
            /// atlas, material and face).</summary>
            TmpFont Copy(TmpFont latin, List<int> copied)
            {
                var glyphs = new List<TmpGlyph>();
                Dictionary<int, TmpGlyph> d = latin.characterDictionary;
                for (int i = 0; i < LatinMap.GetLength(0); i++)
                {
                    TmpGlyph g;
                    if (!d.TryGetValue(LatinMap[i, 1], out g) || g == null) continue;
                    TmpGlyph c = TmpGlyph.Clone(g);
                    c.id = LatinMap[i, 0];
                    glyphs.Add(c);
                    copied.Add(c.id);
                }
                if (glyphs.Count == 0) return null;
                TmpFace face = Scaled(latin.fontInfo, 1f, "LocaForge Ukrainian " + AssetWord + " (Latin)", latin.fontInfo.Padding, latin.fontInfo.AtlasWidth, latin.fontInfo.AtlasHeight);
                return NewFont("LocaForge.Uk." + AssetWord + ".Latin", face, latin.atlas, latin.material, glyphs, latin);
            }

            LfFont Load()
            {
                string path = Path.Combine(dir, File), error;
                LfFont f = null;
                try { f = LfFont.Parse(System.IO.File.ReadAllText(path, Encoding.UTF8), out error); }
                catch (Exception e) { error = e.Message; }
                if (f == null) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry fonts: " + path + ": " + error);
                return f;
            }

            /// <summary>Our OFL letters (only those still needed): the file's atlas uploaded, the face of the game's
            /// Russian font in the file's units (its point size over the template's), a copy of that font's material.</summary>
            TmpFont FromFile(LfFont file, List<int> need)
            {
                if (template == null) return null;
                var glyphs = new List<TmpGlyph>();
                foreach (LfGlyph g in file.Glyphs)
                {
                    if (!need.Contains(g.Id)) continue;
                    glyphs.Add(Glyph(g.Id, g.X, g.Y, g.Width, g.Height, g.XOffset, g.YOffset, g.XAdvance));
                }
                if (glyphs.Count == 0) return null;
                string name = "LocaForge.Uk." + AssetWord + ".Ofl";
                Texture2D atlas = Atlas(file.Pixels, file.Width, file.Height, name + " Atlas");
                TmpFace face = Scaled(template.fontInfo, file.PointSize / template.fontInfo.PointSize, file.Name, file.Padding, file.Width, file.Height);
                return NewFont(name, face, atlas, Mat(template.material, atlas, file.Padding + 1, name + " Material"), glyphs, template);
            }

            string lastDraw = "";

            /// <summary>Letters drawn from the game's own Unity font (Trajan's ye YE: the game's Russian Trajan has them, its
            /// atlases don't), here, into an atlas in memory only: the font asked for them at 3x the template's point size,
            /// its texture read back (Blit + ReadPixels: it is not CPU-readable), each glyph cut out by its UV corners,
            /// checked the right way up (the bar of a Cyrillic GHE at the top), scaled and placed by the template's own
            /// Cyrillic E (its height and top in the atlas), then the same distance field the OFL files have (class Sdf, at
            /// the template's padding). null + why when anything doesn't hold.</summary>
            TmpFont Draw(List<int> want, out string why)
            {
                why = null;
                if (template == null) { why = "no Russian font of the family"; return null; }
                Font font = FindFont(want);
                if (font == null) { why = "it is not loaded"; return null; }
                TmpGlyph refE;
                if (!template.characterDictionary.TryGetValue(0x415, out refE) || refE.height <= 0) { why = "the template has no Cyrillic E"; return null; }
                float p = template.fontInfo.PointSize;
                int pad = Mathf.Max(1, Mathf.RoundToInt(template.fontInfo.Padding)), gs = pad + 1, margin = 16;
                int size = Mathf.Clamp(Mathf.RoundToInt(p * 3f), 48, 400);
                var ids = new List<int>(want);
                ids.Add(0x415);
                ids.Add(0x413);
                font.RequestCharactersInTexture(Chars(ids).Replace(" ", ""), size, FontStyle.Normal);
                Texture tex = font.material != null ? font.material.mainTexture : null;
                if (tex == null) { why = "it has no texture"; return null; }
                Color32[] px = ReadBack(tex);
                var maps = new Dictionary<int, Bitmap>();
                int room = margin * 4 + 8;
                foreach (int id in ids)
                {
                    CharacterInfo ci;
                    if (!font.GetCharacterInfo((char)id, out ci, size, FontStyle.Normal) || ci.glyphWidth <= 0 || ci.glyphHeight <= 0) continue;
                    maps[id] = Cut(px, tex.width, tex.height, ci, room);
                }
                if (!maps.ContainsKey(0x415) || !maps.ContainsKey(0x413)) { why = "it gave no Cyrillic E / GHE at " + size + " px"; return null; }
                if (!Varies(maps[0x415])) { why = "its texture read back empty"; return null; }
                bool flipped = UpsideDown(maps[0x413]);
                if (flipped) foreach (Bitmap b in maps.Values) b.Flip();
                if (UpsideDown(maps[0x413])) { why = "its letters can't be put the right way up"; return null; }
                Bitmap e = maps[0x415];
                int[] ink = Sdf.InkBox(e.Cov, e.W, e.H);
                if (ink == null) { why = "its Cyrillic E is empty"; return null; }
                double ss = (ink[3] - ink[1]) / (double)refE.height, nominal = size / (double)p;
                if (ss < nominal * 0.8 || ss > nominal * 1.25) { why = "its size doesn't match the game's atlas (" + (ss / nominal).ToString("0.00", CultureInfo.InvariantCulture) + " of the expected)"; return null; }
                double dy = refE.yOffset - (e.Oy - ink[1]) / ss;
                var tiles = new List<byte[]>();
                var sizes = new List<int[]>();
                var glyphs = new List<TmpGlyph>();
                foreach (int id in want)
                {
                    Bitmap b;
                    if (!maps.TryGetValue(id, out b)) continue;
                    int[] k = Sdf.InkBox(b.Cov, b.W, b.H);
                    if (k == null) continue;
                    int tw, th;
                    tiles.Add(Sdf.Tile(b.Cov, b.W, b.H, ss, gs, margin, 0, k, out tw, out th));
                    sizes.Add(new int[] { tw, th });
                    glyphs.Add(Glyph(id, 0, 0, (float)((k[2] - k[0]) / ss), (float)((k[3] - k[1]) / ss), (float)((k[0] - b.Ox) / ss), (float)((b.Oy - k[1]) / ss + dy), (float)(b.Advance / ss)));
                }
                if (glyphs.Count == 0) { why = "none of " + Chars(want) + " has ink"; return null; }
                int[] xs, ys;
                const int width = 256;
                int height = Sdf.Pack(sizes, width, out xs, out ys);
                byte[] pixels = new byte[width * height];
                for (int i = 0; i < glyphs.Count; i++)
                {
                    for (int r = 0; r < sizes[i][1]; r++) Buffer.BlockCopy(tiles[i], r * sizes[i][0], pixels, (ys[i] + r) * width + xs[i], sizes[i][0]);
                    glyphs[i].x = xs[i] + margin;
                    glyphs[i].y = ys[i] + margin;
                }
                string name = "LocaForge.Uk." + AssetWord + ".Game";
                Texture2D atlas = Atlas(pixels, width, height, name + " Atlas");
                TmpFace face = Scaled(template.fontInfo, 1f, "LocaForge Ukrainian " + AssetWord + " (drawn from " + font.name + ")", pad, width, height);
                lastDraw = "(at " + size + " px, scale check " + (ss / nominal).ToString("0.000", CultureInfo.InvariantCulture) + ", baseline " + dy.ToString("0.00", CultureInfo.InvariantCulture)
                    + (flipped ? ", read upside down - turned" : "") + ")";
                return NewFont(name, face, atlas, Mat(template.material, atlas, gs, name + " Material"), glyphs, template);
            }

            Font FindFont(List<int> want)
            {
                Font[] all = Resources.FindObjectsOfTypeAll<Font>();
                foreach (Font f in all) if (f != null && f.name == GameFont && f.dynamic) return f;
                foreach (Font f in all)
                    if (f != null && f.dynamic && f.name.StartsWith(GameFont.Replace("_ru", ""), StringComparison.Ordinal) && f.HasCharacter((char)want[0])) return f;
                return null;
            }
        }

        /// <summary>A glyph cut out of a font texture (rows top-down, `room` empty pixels around it) with its pen origin
        /// (Ox, Oy: on the baseline) and advance, in the texture's pixels.</summary>
        sealed class Bitmap
        {
            public byte[] Cov;
            public int W, H, Ox, Oy;
            public double Advance;

            public void Flip()
            {
                var f = new byte[Cov.Length];
                for (int y = 0; y < H; y++) Buffer.BlockCopy(Cov, y * W, f, (H - 1 - y) * W, W);
                Cov = f;                            // the frame is symmetric (room on each side): the origin stays
            }
        }

        static int channel = 3;                     // the texture's coverage: alpha (3), else red (0) - ReadBack decides

        /// <summary>A read-back glyph has a shape (its coverage varies), not one flat value.</summary>
        static bool Varies(Bitmap b)
        {
            int lo = 255, hi = 0;
            foreach (byte v in b.Cov) { if (v < lo) lo = v; if (v > hi) hi = v; }
            return hi - lo >= 64;
        }

        static Color32[] ReadBack(Texture tex)
        {
            RenderTexture rt = RenderTexture.GetTemporary(tex.width, tex.height, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.Linear);
            RenderTexture before = RenderTexture.active;
            try
            {
                Graphics.Blit(tex, rt);
                RenderTexture.active = rt;
                var read = new Texture2D(tex.width, tex.height, TextureFormat.RGBA32, false, true);
                read.ReadPixels(new Rect(0, 0, tex.width, tex.height), 0, 0, false);
                read.Apply(false, false);
                Color32[] px = read.GetPixels32();
                UnityEngine.Object.Destroy(read);
                int lo = 255, hi = 0;
                foreach (Color32 c in px) { if (c.a < lo) lo = c.a; if (c.a > hi) hi = c.a; }
                channel = hi - lo >= 64 ? 3 : 0;
                return px;
            }
            finally
            {
                RenderTexture.active = before;
                RenderTexture.ReleaseTemporary(rt);
            }
        }

        /// <summary>The glyph's pixels by its UV corners (a glyph may sit rotated in a font texture), rows top-down; the
        /// texture's rows are bottom-up (GetPixels32).</summary>
        static Bitmap Cut(Color32[] px, int tw, int th, CharacterInfo ci, int room)
        {
            int gw = ci.glyphWidth, gh = ci.glyphHeight;
            var b = new Bitmap { W = gw + 2 * room, H = gh + 2 * room, Ox = room - ci.minX, Oy = room + ci.maxY, Advance = ci.advance };
            b.Cov = new byte[b.W * b.H];
            Vector2 tl = ci.uvTopLeft, tr = ci.uvTopRight, bl = ci.uvBottomLeft;
            for (int y = 0; y < gh; y++)
                for (int x = 0; x < gw; x++)
                {
                    float fx = (x + 0.5f) / gw, fy = (y + 0.5f) / gh;
                    float u = tl.x + (tr.x - tl.x) * fx + (bl.x - tl.x) * fy, v = tl.y + (tr.y - tl.y) * fx + (bl.y - tl.y) * fy;
                    int sx = Mathf.Clamp(Mathf.FloorToInt(u * tw), 0, tw - 1), sy = Mathf.Clamp(Mathf.FloorToInt(v * th), 0, th - 1);
                    Color32 c = px[sy * tw + sx];
                    b.Cov[(y + room) * b.W + x + room] = channel == 3 ? c.a : c.r;
                }
            return b;
        }

        /// <summary>The Cyrillic GHE upside down: its top band (the bar) narrower than its bottom band (the stem).</summary>
        static bool UpsideDown(Bitmap g)
        {
            int[] k = Sdf.InkBox(g.Cov, g.W, g.H);
            if (k == null) return false;
            int band = Math.Max(1, (k[3] - k[1]) / 7), top = 0, bottom = 0;
            for (int y = 0; y < band; y++)
                for (int x = k[0]; x < k[2]; x++)
                {
                    if (g.Cov[(k[1] + y) * g.W + x] >= Sdf.Inside) top++;
                    if (g.Cov[(k[3] - 1 - y) * g.W + x] >= Sdf.Inside) bottom++;
                }
            return bottom > top;
        }

        static TmpGlyph Glyph(int id, float x, float y, float w, float h, float xo, float yo, float adv)
        {
            var g = new TmpGlyph();
            g.id = id; g.x = x; g.y = y; g.width = w; g.height = h; g.xOffset = xo; g.yOffset = yo; g.xAdvance = adv; g.scale = 1f;
            return g;
        }

        /// <summary>A face (TMProOld's FaceInfo) in other units: lengths times k, the point size too.</summary>
        static TmpFace Scaled(TmpFace f, float k, string name, float padding, float atlasWidth, float atlasHeight)
        {
            var n = new TmpFace();
            n.Name = name; n.PointSize = f.PointSize * k; n.Scale = f.Scale; n.LineHeight = f.LineHeight * k; n.Baseline = f.Baseline * k;
            n.Ascender = f.Ascender * k; n.CapHeight = f.CapHeight * k; n.Descender = f.Descender * k; n.CenterLine = f.CenterLine * k;
            n.SuperscriptOffset = f.SuperscriptOffset * k; n.SubscriptOffset = f.SubscriptOffset * k; n.SubSize = f.SubSize;
            n.Underline = f.Underline * k; n.UnderlineThickness = f.UnderlineThickness * k; n.TabWidth = f.TabWidth * k;
            n.Padding = padding; n.AtlasWidth = atlasWidth; n.AtlasHeight = atlasHeight;
            return n;
        }

        /// <summary>An atlas from top-down rows (Alpha8, as the game's; Unity's rows are bottom-up), not readable after.</summary>
        static Texture2D Atlas(byte[] topDown, int w, int h, string name)
        {
            var raw = new byte[w * h];
            for (int y = 0; y < h; y++) Buffer.BlockCopy(topDown, (h - 1 - y) * w, raw, y * w, w);
            var t = new Texture2D(w, h, TextureFormat.Alpha8, false, true);
            t.name = name;
            t.hideFlags = HideFlags.HideAndDontSave;
            t.filterMode = FilterMode.Bilinear;
            t.wrapMode = TextureWrapMode.Clamp;
            t.LoadRawTextureData(raw);
            t.Apply(false, true);
            return t;
        }

        /// <summary>A copy of the game's Russian font's material on our atlas: the shader and its settings kept, the
        /// texture, its size and the gradient scale (padding + 1) ours.</summary>
        static Material Mat(Material template, Texture2D atlas, int gradientScale, string name)
        {
            var m = new Material(template);
            m.name = name;
            m.hideFlags = HideFlags.HideAndDontSave;
            m.SetTexture("_MainTex", atlas);
            if (m.HasProperty("_TextureWidth")) m.SetFloat("_TextureWidth", atlas.width);
            if (m.HasProperty("_TextureHeight")) m.SetFloat("_TextureHeight", atlas.height);
            if (m.HasProperty("_GradientScale")) m.SetFloat("_GradientScale", gradientScale);
            return m;
        }

        /// <summary>A TMProOld font asset of ours (a unique name: TMProOld keys a font by its name's hash) with the styles
        /// of the game's font it stands next to; kept in memory across scenes (HideAndDontSave).</summary>
        static TmpFont NewFont(string name, TmpFace face, Texture2D atlas, Material material, List<TmpGlyph> glyphs, TmpFont styles)
        {
            TmpFont a = ScriptableObject.CreateInstance<TmpFont>();
            a.name = name;
            a.hideFlags = HideFlags.HideAndDontSave;
            a.fontAssetType = styles.fontAssetType;
            a.AddFaceInfo(face);
            a.AddGlyphInfo(glyphs.ToArray());
            a.AddKerningInfo(new TmpKerning());
            a.atlas = atlas;
            a.material = material;
            a.fallbackFontAssets = new List<TmpFont>();
            a.fontWeights = styles.fontWeights;
            a.normalStyle = styles.normalStyle;
            a.normalSpacingOffset = styles.normalSpacingOffset;
            a.boldStyle = styles.boldStyle;
            a.boldSpacing = styles.boldSpacing;
            a.italicStyle = styles.italicStyle;
            a.tabSize = styles.tabSize;
            a.ReadFontDefinition();
            ours.Add(a);
            return a;
        }
    }

    // ---- the pure font classes (no Unity: test/tc-fonts.test.mjs compiles them with csc and runs them) ----

    /// <summary>A signed distance field from a glyph's coverage - tools/bake_sdf.py's algorithm line for line (the test
    /// holds the two to the same bytes): the outline = where the coverage crosses 127.5 between two 4-neighbours on either
    /// side of 128; a texel = 0.5 - d / (2 GS) at its centre (d in texels, > 0 outside, the outline moved by `grow`), the
    /// game's own encoding (measured on its atlases).</summary>
    internal static class Sdf
    {
        public const int Inside = 128;
        public const double Level = 127.5;

        /// <summary>The ink box [x0, y0, x1, y1] (end exclusive) of a coverage bitmap, rows top-down; null if empty.</summary>
        public static int[] InkBox(byte[] cov, int w, int h)
        {
            int x0 = w, y0 = h, x1 = -1, y1 = -1;
            for (int y = 0; y < h; y++)
            {
                int r = y * w;
                for (int x = 0; x < w; x++)
                {
                    if (cov[r + x] < Inside) continue;
                    if (x < x0) x0 = x;
                    if (x > x1) x1 = x;
                    if (y < y0) y0 = y;
                    y1 = y;
                }
            }
            return x1 < 0 ? null : new int[] { x0, y0, x1 + 1, y1 + 1 };
        }

        /// <summary>The outline's points, x and y in turn (hi-res pixels; a pixel's centre at +0.5).</summary>
        public static List<double> Outline(byte[] cov, int w, int h)
        {
            var pts = new List<double>();
            for (int y = 0; y < h; y++)
            {
                int r = y * w;
                for (int x = 0; x < w; x++)
                {
                    int a = cov[r + x];
                    bool ain = a >= Inside;
                    if (x + 1 < w)
                    {
                        int b = cov[r + x + 1];
                        if ((b >= Inside) != ain) { pts.Add(x + 0.5 + (Level - a) / (b - a)); pts.Add(y + 0.5); }
                    }
                    if (y + 1 < h)
                    {
                        int b = cov[r + w + x];
                        if ((b >= Inside) != ain) { pts.Add(x + 0.5); pts.Add(y + 0.5 + (Level - a) / (b - a)); }
                    }
                }
            }
            return pts;
        }

        /// <summary>The glyph's tile (tw x th texels, rows top-down): the ink box (grown by `grow` hi-res pixels a side) +
        /// `margin` texels; ss = hi-res pixels per texel, gs = the gradient scale (padding + 1).</summary>
        public static byte[] Tile(byte[] cov, int w, int h, double ss, int gs, int margin, double grow, int[] ink, out int tw, out int th)
        {
            int ix0 = ink[0], iy0 = ink[1], ix1 = ink[2], iy1 = ink[3];
            tw = (int)Math.Ceiling((ix1 - ix0 + 2 * grow) / ss - 1e-9) + 2 * margin;
            th = (int)Math.Ceiling((iy1 - iy0 + 2 * grow) / ss - 1e-9) + 2 * margin;
            double reach = gs * ss + Math.Abs(grow);
            var buckets = new Dictionary<long, List<double>>();
            List<double> pts = Outline(cov, w, h);
            for (int i = 0; i < pts.Count; i += 2)
            {
                long key = Key((int)Math.Floor(pts[i] / reach), (int)Math.Floor(pts[i + 1] / reach));
                List<double> l;
                if (!buckets.TryGetValue(key, out l)) buckets[key] = l = new List<double>();
                l.Add(pts[i]);
                l.Add(pts[i + 1]);
            }
            double lim = reach * reach;
            var outp = new byte[tw * th];
            for (int ty = 0; ty < th; ty++)
            {
                double hy = (iy0 - grow) + (ty - margin + 0.5) * ss;
                for (int tx = 0; tx < tw; tx++)
                {
                    double hx = (ix0 - grow) + (tx - margin + 0.5) * ss;
                    int px = (int)Math.Floor(hx), py = (int)Math.Floor(hy);
                    bool inside = px >= 0 && px < w && py >= 0 && py < h && cov[py * w + px] >= Inside;
                    int bx = (int)Math.Floor(hx / reach), by = (int)Math.Floor(hy / reach);
                    double best = lim;
                    for (int cy = by - 1; cy <= by + 1; cy++)
                        for (int cx = bx - 1; cx <= bx + 1; cx++)
                        {
                            List<double> l;
                            if (!buckets.TryGetValue(Key(cx, cy), out l)) continue;
                            for (int i = 0; i < l.Count; i += 2)
                            {
                                double qx = l[i], qy = l[i + 1];
                                double d2 = (qx - hx) * (qx - hx) + (qy - hy) * (qy - hy);
                                if (d2 < best) best = d2;
                            }
                        }
                    double d = Math.Sqrt(best) / ss;
                    double s = (inside ? -d : d) - grow / ss;
                    double v = 0.5 - s / (2 * gs);
                    v = v < 0 ? 0.0 : v > 1 ? 1.0 : v;
                    outp[ty * tw + tx] = (byte)(int)Math.Floor(v * 255 + 0.5);
                }
            }
            return outp;
        }

        static long Key(int x, int y) { return ((long)x << 32) ^ (uint)y; }

        /// <summary>Shelf packing in order (tools/bake_sdf.py pack): each {w, h} at (xs[i], ys[i]) from the top-left ->
        /// the atlas height, a multiple of 4.</summary>
        public static int Pack(List<int[]> sizes, int width, out int[] xs, out int[] ys)
        {
            xs = new int[sizes.Count];
            ys = new int[sizes.Count];
            int x = 0, y = 0, row = 0;
            for (int i = 0; i < sizes.Count; i++)
            {
                if (sizes[i][0] > width) throw new ArgumentException("a tile wider than the atlas");
                if (x + sizes[i][0] > width) { x = 0; y += row; row = 0; }
                xs[i] = x;
                ys[i] = y;
                x += sizes[i][0];
                if (sizes[i][1] > row) row = sizes[i][1];
            }
            return (y + row + 3) / 4 * 4;
        }
    }

    /// <summary>A glyph of a .lffont file: its id, its rect in the atlas (x, y from the top) and its metrics at the file's
    /// point size - as TMProOld's TMP_Glyph.</summary>
    internal sealed class LfGlyph
    {
        public int Id, X, Y;
        public float Width, Height, XOffset, YOffset, XAdvance;
    }

    /// <summary>LocaForge's font file (tools/bake_sdf.py writes it): "LocaForge.Font&lt;TAB&gt;1", then name / source /
    /// pointSize / padding / atlas lines, a "G" line per glyph, the pixels (Alpha8, rows top-down, runs of 0 and 255
    /// coded as the byte and a count, base64) and "count" last - a file cut short is refused.</summary>
    internal sealed class LfFont
    {
        public string Name = "", Source = "";
        public float PointSize;
        public int Padding, Width, Height;
        public byte[] Pixels;
        public readonly List<LfGlyph> Glyphs = new List<LfGlyph>();

        public static LfFont Parse(string text, out string error)
        {
            error = null;
            string[] rows = (text ?? "").Replace("\r", "").Split('\n');
            string[] head = rows[0].Split('\t');
            if (head.Length < 2 || head[0] != "LocaForge.Font" || head[1] != "1") { error = "not a LocaForge font file (version 1)"; return null; }
            var f = new LfFont();
            int count = -1;
            byte[] packed = null;
            CultureInfo inv = CultureInfo.InvariantCulture;
            try
            {
                for (int i = 1; i < rows.Length; i++)
                {
                    if (rows[i].Length == 0) continue;
                    string[] c = rows[i].Split('\t');
                    switch (c[0])
                    {
                        case "G":
                            f.Glyphs.Add(new LfGlyph
                            {
                                Id = int.Parse(c[1], inv), X = int.Parse(c[2], inv), Y = int.Parse(c[3], inv),
                                Width = float.Parse(c[4], inv), Height = float.Parse(c[5], inv), XOffset = float.Parse(c[6], inv),
                                YOffset = float.Parse(c[7], inv), XAdvance = float.Parse(c[8], inv)
                            });
                            break;
                        case "name": f.Name = c[1]; break;
                        case "source": f.Source = c[1]; break;
                        case "pointSize": f.PointSize = float.Parse(c[1], inv); break;
                        case "padding": f.Padding = int.Parse(c[1], inv); break;
                        case "atlas": f.Width = int.Parse(c[1], inv); f.Height = int.Parse(c[2], inv); break;
                        case "pixels": packed = Convert.FromBase64String(c[1]); break;
                        case "count": count = int.Parse(c[1], inv); break;
                    }
                }
            }
            catch (Exception e) { error = "unreadable: " + e.Message; return null; }
            if (count != f.Glyphs.Count) { error = "incomplete: " + f.Glyphs.Count + " glyphs, " + count + " expected"; return null; }
            if (f.Width <= 0 || f.Height <= 0 || f.PointSize <= 0 || packed == null) { error = "no atlas"; return null; }
            f.Pixels = Unrle(packed, f.Width * f.Height);
            if (f.Pixels == null) { error = "the pixels are not the atlas's size"; return null; }
            foreach (LfGlyph g in f.Glyphs)
                if (g.X < 0 || g.Y < 0 || g.X + g.Width > f.Width || g.Y + g.Height > f.Height) { error = "glyph " + g.Id + " is outside the atlas"; return null; }
            return f;
        }

        /// <summary>The pixels back: 0 n and 255 n are n of them; any other byte is itself. null unless exactly `size`.</summary>
        public static byte[] Unrle(byte[] data, int size)
        {
            var o = new byte[size];
            int n = 0;
            for (int i = 0; i < data.Length; i++)
            {
                byte v = data[i];
                int run = 1;
                if (v == 0 || v == 255)
                {
                    if (i + 1 >= data.Length) return null;
                    run = data[++i];
                }
                if (n + run > size) return null;
                for (int k = 0; k < run; k++) o[n++] = v;
            }
            return n == size ? o : null;
        }
    }
    // ---- end of the pure font classes ----

    /// <summary>The look's weight (DEF-252, the author's weight setting - "tovshchyna", 2026-12-12): a dilation of the Cyrillic glyphs while
    /// Ukrainian is selected. Measured offline in the game's atlases (UnityPy, read-only): the Russian body font
    /// russian_body draws its Cyrillic stems ~16% thinner than the English Perpetua's Latin ones (Cyrillic pe 0.055 em, Latin n 0.066)
    /// with a 4x narrower SDF spread; the titles' Cyrillic (russian_title) is as heavy as Trajan's Latin. Every material
    /// that draws these glyphs reads a Cyrillic atlas (_MainTex): the game's Russian fonts' (FamilyOf), ours (the
    /// letters they lack) - the texts' own copies (ChangeFontByLanguage), the fallback copies TMProOld makes from the text's
    /// material for another font's glyphs (TMP_MaterialManager.GetFallbackMaterial: TMP Settings' matchMaterialPreset is
    /// on, so a fallback glyph gets the text's own material with the fallback's atlas - its _FaceDilate 0, as every
    /// material of the game's), the fonts' own. Each gets _FaceDilate = its own + the weight: a material change, no layout
    /// (the quads keep the text's padding: at +0.2 the glyph grows ~1 texel of a 181-texel em past its box's half-texel
    /// pad - nothing to see). The materials are found by a scan (Resources.FindObjectsOfTypeAll) when the weight or the
    /// language changes and after a scene loads, and as TMProOld makes them (a postfix on GetFallbackMaterial); their own
    /// values remembered and put back when Ukrainian is unselected or the weight goes to 0. A copy made from a material
    /// already dilated carries the weight: its own is its source's (the postfix), or - found by the scan - its value less
    /// the weight when it equals the weight exactly.</summary>
    internal static class TcWeight
    {
        static readonly Dictionary<Material, float> own = new Dictionary<Material, float>();   // the materials we dilated: their own value
        static readonly HashSet<int> seen = new HashSet<int>();         // materials the postfix looked at (dilated or not ours)
        static readonly HashSet<int> atlases = new HashSet<int>();      // the Cyrillic atlases (instance ids)
        static readonly HashSet<int> notAtlas = new HashSet<int>();     // textures found to be none of them
        static float applied;                                           // the weight on the materials now
        static bool hooked, saidError;
        static int dilate, mainTex;

        public static void Hook(HarmonyLib.Harmony h)
        {
            dilate = Shader.PropertyToID("_FaceDilate");
            mainTex = Shader.PropertyToID("_MainTex");
            Type mm = typeof(TmpText).Assembly.GetType("TMProOld.TMP_MaterialManager", false);
            MethodInfo m = mm != null ? mm.GetMethod("GetFallbackMaterial", BindingFlags.Public | BindingFlags.Static, null, new Type[] { typeof(Material), typeof(Material) }, null) : null;
            if (m == null) { Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry weight: TMP_MaterialManager.GetFallbackMaterial not found - the weight reaches the materials there at its change and each scene load only"); }
            else
            {
                h.Patch(m, null, new HarmonyLib.HarmonyMethod(typeof(TcWeight).GetMethod("AfterFallback", BindingFlags.NonPublic | BindingFlags.Static)));
                hooked = true;
            }
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry weight: hooked" + (hooked ? " - TMProOld's fallback materials" : "") + "; the look's weight (" + LookRuntime.Current.Weight.ToString("0.##", CultureInfo.InvariantCulture) + ") thickens the Cyrillic glyphs while Ukrainian is selected");
        }

        /// <summary>Every frame (TcAdapter.Tick): the weight the materials should have now - the look's while Ukrainian
        /// is selected, else none.</summary>
        public static void Frame(bool isUk)
        {
            float want = isUk ? (float)LookRuntime.Current.Weight : 0f;
            if (Math.Abs(want - applied) < 1e-4f) return;
            try { Apply(want); }
            catch (Exception e) { Error("the weight: " + e); }
        }

        /// <summary>A scene was loaded: its fonts' materials, found by the scan, get the weight.</summary>
        public static void Scene()
        {
            if (applied == 0f) return;
            try { Scan(applied); }
            catch (Exception e) { Error("the weight after a scene load: " + e); }
        }

        static void Error(string line)
        {
            if (saidError) return;
            saidError = true;
            Plugin.Log.LogError("LocaForge.Locale: Team Cherry weight: " + line);
        }

        static void Apply(float w)
        {
            float was = applied;
            applied = w;
            if (w == 0f)
            {
                int n = 0;
                foreach (KeyValuePair<Material, float> kv in own) if (kv.Key != null) { kv.Key.SetFloat(dilate, kv.Value); n++; }
                own.Clear();
                seen.Clear();
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry weight: " + n + " material(s) back at their own weight");
                return;
            }
            foreach (KeyValuePair<Material, float> kv in own) if (kv.Key != null) kv.Key.SetFloat(dilate, kv.Value + w);
            int found = Scan(w);
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry weight " + w.ToString("+0.##;-0.##", CultureInfo.InvariantCulture) + " (was " + was.ToString("0.##", CultureInfo.InvariantCulture) + "): "
                + own.Count + " material(s) of the Cyrillic glyphs (" + found + " new), " + atlases.Count + " Cyrillic atlas(es)");
        }

        /// <summary>The materials there now that read a Cyrillic atlas and aren't dilated yet: dilated. Returns how many.</summary>
        static int Scan(float w)
        {
            notAtlas.Clear();
            Atlases();
            int n = 0;
            foreach (Material m in Resources.FindObjectsOfTypeAll<Material>())
            {
                if (m == null || own.ContainsKey(m) || !Draws(m, false)) continue;
                float v = m.GetFloat(dilate);
                if (Math.Abs(v - w) < 1e-4f) v -= w;                    // a copy of one already dilated: its own is the source's
                Put(m, v, w);
                n++;
            }
            return n;
        }

        /// <summary>The atlases of the game's Russian fonts and of ours (TcFonts.Cyrillic), as they are now.</summary>
        static void Atlases()
        {
            foreach (TmpFont f in Resources.FindObjectsOfTypeAll<TmpFont>())
            {
                if (f == null || !TcFonts.Cyrillic(f)) continue;
                if (f.atlas != null) atlases.Add(f.atlas.GetInstanceID());
                Material fm = f.material;
                if (fm != null && fm.HasProperty(mainTex)) { Texture t = fm.GetTexture(mainTex); if (t != null) atlases.Add(t.GetInstanceID()); }
            }
        }

        /// <summary>Does the material read a Cyrillic atlas? `refresh`: an atlas not known yet - the fonts looked at again
        /// once (a font loaded since; the scan has just looked).</summary>
        static bool Draws(Material m, bool refresh)
        {
            if (!m.HasProperty(dilate) || !m.HasProperty(mainTex)) return false;
            Texture t = m.GetTexture(mainTex);
            if (t == null) return false;
            int id = t.GetInstanceID();
            if (atlases.Contains(id)) return true;
            if (notAtlas.Contains(id)) return false;
            if (refresh) Atlases();
            if (atlases.Contains(id)) return true;
            notAtlas.Add(id);
            return false;
        }

        static void Put(Material m, float ownValue, float w)
        {
            own[m] = ownValue;
            m.SetFloat(dilate, ownValue + w);
        }

        /// <summary>TMProOld made (or found in its cache) the material for another font's glyphs: the text's material
        /// `__0` with the fallback font's atlas. A Cyrillic one gets the weight - its own value its source's.</summary>
        static void AfterFallback(Material __0, Material __result)
        {
            if (applied == 0f || __result == null) return;
            try
            {
                int id = __result.GetInstanceID();
                if (!seen.Add(id) || own.ContainsKey(__result) || !Draws(__result, true)) return;
                float src;
                float v = __0 != null && own.TryGetValue(__0, out src) ? src : __result.GetFloat(dilate);
                Put(__result, v, applied);
            }
            catch (Exception e) { Error("a fallback material: " + e); }
        }
    }

    /// <summary>DEF-264 (2026-12-13): TMProOld's fallback materials released a frame later, as TMP's own later versions
    /// do. The game's TMP 1.x copy keeps one material per (text material, fallback atlas) in a cache
    /// (TMP_MaterialManager): GetFallbackMaterial hands it out uncounted, a sub-mesh counts it only once it holds it
    /// (set_fallbackMaterial: the old one released, then the new one added), and ReleaseFallbackMaterial destroys it at
    /// once (DestroyImmediate) when its count is 1 or less. TextMeshPro.SetArraySizes takes every fallback material of a
    /// new text from the cache first and gives them to the sub-meshes after. So when two fallback fonts swap places
    /// between two texts of one object (our i yi from the game's Latin atlas, ye ghe from ours: "...ye...i" shown, then
    /// "...i...ye"), sub-mesh 1 releases the material sub-mesh 2 is about to get; the game destroys it, sub-mesh 2 gets a
    /// dead material (UpdateMaterial returns on null: its renderer keeps the other atlas) and the letters are cut out of
    /// the wrong atlas - specks, until the text changes again (the author's screenshot: the inventory's tool
    /// description). The game's RU and EN texts seldom use two fallback fonts at once; ours do (TcFonts: two for body
    /// text, three for titles).
    /// A prefix on ReleaseFallbackMaterial only lowers the count (never below 0) and queues a material at 0; the next
    /// frame's sweep (TcAdapter's Init / Tick) destroys it only if it is still at 0 - TMP's own deferred route
    /// (RemoveFallbackMaterialReference + CleanupFallbackMaterials, which the game never calls; its Cleanup never empties
    /// its list either). The count and the cache are the game's own private statics, by name; one missing: not hooked
    /// (logged), the game's release stays. Only while our letters are in (`on`); otherwise the game's own release runs.
    /// A material the game gives a sub-mesh while it waits at 0, held from before its release (not taken from the cache
    /// again since - the case above), is logged: each one is a text the game would have drawn from the wrong atlas.</summary>
    internal static class TcRelease
    {
        static IDictionary fallbacks;                  // TMP_MaterialManager.m_fallbackMaterials: key -> FallbackMaterial
        static IDictionary lookup;                     // m_fallbackMaterialLookup: the material's instance id -> key
        static FieldInfo count, material;              // FallbackMaterial.count / .fallbackMaterial
        static readonly Dictionary<long, bool> waiting = new Dictionary<long, bool>();   // at 0 since a release: taken from the cache again since?
        static Func<bool> on;
        static int kept;
        static bool saidError;

        public static void Hook(HarmonyLib.Harmony h, Func<bool> isOn)
        {
            on = isOn;
            const BindingFlags st = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
            const BindingFlags inst = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
            var missing = new List<string>();
            Type mm = typeof(TmpText).Assembly.GetType("TMProOld.TMP_MaterialManager", false);
            MethodInfo release = null, add = null, get = null;
            if (mm == null) missing.Add("TMProOld.TMP_MaterialManager");
            else
            {
                Type entry = mm.GetNestedType("FallbackMaterial", BindingFlags.Public | BindingFlags.NonPublic);
                FieldInfo fb = mm.GetField("m_fallbackMaterials", st), lk = mm.GetField("m_fallbackMaterialLookup", st);
                fallbacks = fb != null ? fb.GetValue(null) as IDictionary : null;
                lookup = lk != null ? lk.GetValue(null) as IDictionary : null;
                count = entry != null ? entry.GetField("count", inst) : null;
                material = entry != null ? entry.GetField("fallbackMaterial", inst) : null;
                Type[] one = { typeof(Material) };
                release = mm.GetMethod("ReleaseFallbackMaterial", st, null, one, null);
                add = mm.GetMethod("AddFallbackMaterialReference", st, null, one, null);
                get = mm.GetMethod("GetFallbackMaterial", st, null, new Type[] { typeof(Material), typeof(Material) }, null);
                if (fallbacks == null) missing.Add("m_fallbackMaterials");
                if (lookup == null) missing.Add("m_fallbackMaterialLookup");
                if (count == null || count.FieldType != typeof(int)) missing.Add("FallbackMaterial.count");
                if (material == null) missing.Add("FallbackMaterial.fallbackMaterial");
                if (entry != null && entry.IsValueType) missing.Add("FallbackMaterial as a class");   // a struct's count would be set on a copy
                if (release == null) missing.Add("ReleaseFallbackMaterial");
            }
            if (missing.Count > 0)
            {
                Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry release: not hooked - " + Plugin.Join(missing, 6)
                    + " not found - the game's own release stays (a letter may show as specks until its text changes: DEF-264)");
                return;
            }
            h.Patch(release, Method("BeforeRelease"), null);
            if (add != null) h.Patch(add, Method("BeforeAdd"), null);         // the log's evidence only
            if (get != null) h.Patch(get, null, Method("AfterGet"));
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry release: hooked - TMProOld's fallback materials are released a frame later (DEF-264)");
        }

        static HarmonyLib.HarmonyMethod Method(string name)
        {
            return new HarmonyLib.HarmonyMethod(typeof(TcRelease).GetMethod(name, BindingFlags.NonPublic | BindingFlags.Static));
        }

        /// <summary>The game's release: the count lowered, a material at 0 queued for the sweep - nothing destroyed here.</summary>
        static bool BeforeRelease(Material __0)
        {
            if (on == null || !on()) return true;
            try
            {
                if (ReferenceEquals(__0, null)) return false;               // the game's own does nothing then either
                object key = lookup[__0.GetInstanceID()];
                object fm = key != null ? fallbacks[key] : null;
                if (fm == null) return false;                               // not in the cache: the game's own does nothing
                int n = (int)count.GetValue(fm);
                if (n > 0) count.SetValue(fm, --n);
                if (n < 1) waiting[(long)key] = false;
                return false;
            }
            catch (Exception e) { Error("a release: " + e); return true; }
        }

        /// <summary>A waiting material handed out from the cache again: the game would have made a new one there.</summary>
        static void AfterGet(Material __result)
        {
            if (waiting.Count == 0 || ReferenceEquals(__result, null)) return;
            try
            {
                object key = lookup[__result.GetInstanceID()];
                if (key != null && waiting.ContainsKey((long)key)) waiting[(long)key] = true;
            }
            catch (Exception e) { Error("a fallback material: " + e); }
        }

        /// <summary>A waiting material given to a sub-mesh, held from before its release: the game had destroyed it.</summary>
        static void BeforeAdd(Material __0)
        {
            if (waiting.Count == 0 || ReferenceEquals(__0, null)) return;
            try
            {
                object key = lookup[__0.GetInstanceID()];
                bool again;
                if (key == null || !waiting.TryGetValue((long)key, out again) || again) return;
                object fm = fallbacks[key];
                if (fm == null || (int)count.GetValue(fm) > 0) return;
                kept++;
                if (kept <= 5 || kept % 100 == 0)
                {
                    Texture t = __0.HasProperty("_MainTex") ? __0.GetTexture("_MainTex") : null;
                    Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry release: kept '" + __0.name + "' (atlas '" + (t != null ? t.name : "?")
                        + "') - released and given out again in one text; the game's own release had destroyed it (DEF-264) - " + kept + " so far");
                }
            }
            catch (Exception e) { Error("a reference: " + e); }
        }

        /// <summary>Every frame: the materials still at 0 since their release are destroyed and leave the cache.</summary>
        public static void Frame()
        {
            if (waiting.Count == 0) return;
            try
            {
                foreach (KeyValuePair<long, bool> kv in waiting)
                {
                    object fm = fallbacks[kv.Key];
                    if (fm == null || (int)count.GetValue(fm) > 0) continue;
                    var m = material.GetValue(fm) as Material;
                    fallbacks.Remove(kv.Key);
                    if (!ReferenceEquals(m, null))
                    {
                        lookup.Remove(m.GetInstanceID());
                        if (m != null) UnityEngine.Object.Destroy(m);
                    }
                }
            }
            catch (Exception e) { Error("the sweep: " + e); }
            waiting.Clear();
        }

        static void Error(string line)
        {
            if (saidError) return;
            saidError = true;
            Plugin.Log.LogError("LocaForge.Locale: Team Cherry release: " + line);
        }
    }

    /// <summary>A Ukrainian text the screen can't hold gets a smaller font - only then, and only while Ukrainian is
    /// selected (the author approved it 2026-12-11; decisions.md -> "The separate locale: Team Cherry's texts that don't
    /// fit"). The game check of 2026-12-11 showed two, and neither overflows anything but the screen as the game built it:
    /// a boss's title card (the HUD camera's TextMeshPro "Title Large Main": one line of Trajan, its box 19 x 4 units -
    /// narrower than its own English) and a controller screen's label (a UGUI Text in a 510-unit box that itself runs
    /// past the screen's right edge). So the yardstick is the screen, not the text's own box. Generic, after the game's
    /// own layout (Harmony postfixes; the types and methods by name, each missing one logged):
    ///   - TMProOld TextMeshPro / TextMeshProUGUI.GenerateTextMesh: the visible glyphs' edges (characterInfo - not
    ///     textBounds, whose right end is the last letter's advance, its letter spacing included);
    ///   - UnityEngine.UI.Text.OnPopulateMesh: its width (preferredWidth) placed in its box by its alignment;
    /// projected to the screen - a screen-space canvas's own camera, or, for a TextMeshPro outside a canvas, the game's
    /// HUD camera (GameCameras.hudCamera) when it renders the text's layer (a text in the game's world moves with the
    /// camera: never fitted). Past the screen (Edge inside each edge): the size that fits, about the text's alignment
    /// point, never above the text's look size and never below the look's minimum of its own (FitMath); set on the next
    /// frame (a size set inside the canvas rebuild would be refused). Left alone by the fit: a text that wraps over more
    /// lines than its own line breaks make (smaller, it re-wraps to its box and is no narrower) - and a HUD TextMeshPro
    /// with word wrap on at all (its box slides, zooms, pans with its pane or the map) -, one the game sizes itself
    /// (enableAutoSizing / resizeTextForBestFit), one whose alignment point is itself off the screen (placed there on
    /// purpose, a pane sliding in), a TextMeshPro measuring run (GetTextInfo) and a layout group's measuring pass (the
    /// margins k_LargePositiveFloat: one unwrapped line - DEF-251). A measurement that would change a size or the overflow
    /// list is acted on only when it is steady (the same span Settle s later, on another frame) and the text is seen (not
    /// faded out, its renderer on); until then the text is watched - looked at again every 0.05 s for at most 10 s. A text
    /// made smaller is looked at again every 0.25 s (it may have moved and fit now) and whenever the game lays it out
    /// again; one that wraps goes back to the look's size; a size the game sets itself
    /// (ChangeFontByLanguage) is its own size from then on. Ukrainian unselected: every text we changed is back at its own
    /// size (and wrap). Each one is logged once, with its text: "LocaForge.Locale: Team Cherry fit: '...' (parent/name) ran
    /// past the screen's ...".
    /// The look in the game (LookRuntime, the author's plan of 2026-12-11): the same hooks give every Ukrainian text the
    /// look's size - its own size times the look's scale (one text's override instead, by its place or its line: Rule) -
    /// and, for an override that says so, its wrap; the fit works from that size, with the look's minimum, and only when
    /// the look says it is on. A text that runs past the screen at the look's size goes on the overflow list (its place,
    /// line, text, sizes - LookRuntime.Overflows), and comes off it once it fits there. A reload of the look (LocaForge
    /// changed look.tsv while the game runs) lays every text out again (Relayout), as does selecting Ukrainian.</summary>
    internal static class TcFit
    {
        const float Again = 0.25f;                   // a fitted text looked at again this often (s)
        const float Sweep = 5f;                      // texts destroyed since: forgotten this often (s)
        const float WatchEvery = 0.05f;              // a text whose measurement isn't steady yet: looked at again this often (s)
        const float WatchFor = 10f;                  // ... for at most this long (s) - a text that keeps moving is never fitted
        const int MaxSaid = 200;                     // fitted texts logged, at most
        // a text we changed: its own size, ours, the look's size for it, its own wrap while ours is on it (-1: not ours);
        // our move of a centred line (its own units: its margins +Shift left, -Shift right) and its own margins under it;
        // Leader = the text whose centring moved it along (a line of the same card), 0 = its own
        sealed class Entry { public UnityEngine.Object Text; public float Orig, Ours, Base, Shift; public int OrigWrap = -1, Leader; public Vector4 OwnMargin; }
        sealed class Change { public UnityEngine.Object Text; public int Id, Wrap = -1, OwnWrap = -1, Leader; public float Orig, From, To, Base, ShiftFrom, ShiftTo, Moved; public bool Floored, Fit, Centred; public string Edges, Shown; public Vector4 OwnMargin; }
        sealed class Listed { public string Text, Path; }   // a text on the overflow list: what it showed, its place
        // a measurement not acted on yet: when, at what size, of what text, its span and view (FitMath.Same)
        sealed class Sample { public float At, Cur; public int Frame; public string Shown; public double L, R, Lo, Hi; }
        sealed class Watched { public UnityEngine.Object Text; public float Until; }
        static Func<bool> active;
        static bool uk, wasOn, busy, quiet;
        static int lookSeen;
        static readonly Dictionary<int, int> cards = new Dictionary<int, int>();         // a card (a parent) -> its line we centred on the screen (its other lines follow)
        static readonly Dictionary<int, Entry> fitted = new Dictionary<int, Entry>();   // the texts we changed, by instance
        static readonly List<Change> pending = new List<Change>();
        static readonly Dictionary<int, Listed> listed = new Dictionary<int, Listed>();   // the texts on the overflow list, by instance
        static readonly Dictionary<int, Sample> samples = new Dictionary<int, Sample>();     // measurements waiting to be steady
        static readonly Dictionary<int, Watched> watched = new Dictionary<int, Watched>();   // ... their texts, looked at again
        static readonly Dictionary<int, UnityEngine.Object> stale = new Dictionary<int, UnityEngine.Object>();   // last laid out by TMP's measuring pass
        static readonly HashSet<string> said = new HashSet<string>(StringComparer.Ordinal);
        static FieldInfo renderMode, marginWidth, marginHeight, camsInstance, camsHud;
        static float large = 32768f;                 // TMP_Text.k_LargePositiveFloat: the margin of a layout measuring pass
        static Type tmpUgui;
        static Camera hud;
        static float hudAt = -100f, againAt, sweepAt, watchAt;
        static int logged;

        public static void Hook(HarmonyLib.Harmony h, Func<bool> on)
        {
            active = on;
            const BindingFlags st = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
            const BindingFlags inst = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
            var done = new List<string>();
            var missing = new List<string>();
            Assembly game = typeof(TmpText).Assembly;
            renderMode = typeof(TmpText).GetField("m_renderMode", inst);
            if (renderMode == null) missing.Add("TMP_Text.m_renderMode (a measuring run counts as a layout)");
            marginWidth = typeof(TmpText).GetField("m_marginWidth", inst);
            marginHeight = typeof(TmpText).GetField("m_marginHeight", inst);
            FieldInfo lp = typeof(TmpText).GetField("k_LargePositiveFloat", st);
            if (lp != null) { try { large = Convert.ToSingle(lp.GetValue(null), CultureInfo.InvariantCulture); } catch (Exception) { } }
            if (marginWidth == null || marginHeight == null) missing.Add("TMP_Text.m_marginWidth / m_marginHeight (a layout group's measuring pass - one line, no box - would be measured)");
            tmpUgui = game.GetType("TMProOld.TextMeshProUGUI", false);
            foreach (string name in new string[] { "TMProOld.TextMeshPro", "TMProOld.TextMeshProUGUI" })
            {
                Type t = game.GetType(name, false);
                MethodInfo m = t != null ? t.GetMethod("GenerateTextMesh", inst | BindingFlags.DeclaredOnly, null, Type.EmptyTypes, null) : null;
                if (Hook(h, m, "AfterTmp", name + ".GenerateTextMesh", missing)) done.Add(t.Name);
            }
            Type ui = typeof(UnityEngine.UI.Text);
            if (Hook(h, ui.GetMethod("OnPopulateMesh", inst | BindingFlags.DeclaredOnly, null, new Type[] { typeof(UnityEngine.UI.VertexHelper) }, null), "AfterUi", "UnityEngine.UI.Text.OnPopulateMesh", missing))
                done.Add("the UI texts (Text)");
            Type cams = Type.GetType("GameCameras, Assembly-CSharp", false);
            camsInstance = cams != null ? cams.GetField("_instance", st) : null;
            camsHud = cams != null ? cams.GetField("hudCamera", inst) : null;
            if (camsInstance == null || camsHud == null) missing.Add("GameCameras._instance / hudCamera (a TextMeshPro outside a canvas - the title cards - is left as it is)");
            if (done.Count > 0) LookRuntime.Sizing();                // this run's list of the texts that don't fit (empty at first)
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: hooked - " + (done.Count > 0 ? string.Join(", ", done.ToArray()) : "nothing")
                + "; a Ukrainian text past the screen gets a smaller font, and every Ukrainian text the look's size - the look: " + LookRuntime.Current.Summary());
            if (missing.Count > 0) Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry fit: not hooked - " + Plugin.Join(missing, 10));
        }

        static bool Hook(HarmonyLib.Harmony h, MethodInfo target, string postfix, string what, List<string> missing)
        {
            if (target == null) { missing.Add(what + ": not found"); return false; }
            try { h.Patch(target, null, new HarmonyLib.HarmonyMethod(typeof(TcFit).GetMethod(postfix, BindingFlags.NonPublic | BindingFlags.Static))); return true; }
            catch (Exception e) { missing.Add(what + ": " + e.Message); return false; }
        }

        /// <summary>The game's language now (TcFonts' switch hook, TcAdapter's poll): texts are sized only under UK.</summary>
        public static void Language(bool isUk) { uk = isUk; }

        static bool On { get { return uk && active != null && active(); } }

        static void Once(string key, string line)
        {
            if (!said.Add("!" + key)) return;
            Plugin.Log.LogWarning("LocaForge.Locale: Team Cherry fit: " + line);
        }

        // ---- the hooks: measured after the game's layout, set on the next frame ----
        static void AfterTmp(object __instance)
        {
            if (busy || __instance == null || !On) return;
            busy = true;
            try { Tmp(__instance, true); }
            catch (Exception e) { Once("tmp", "TextMesh Pro: " + e); }
            finally { busy = false; }
        }

        static void AfterUi(object __instance)
        {
            if (busy || __instance == null || !On) return;
            busy = true;
            try { Ui(__instance); }
            catch (Exception e) { Once("ui", "the UI texts: " + e); }
            finally { busy = false; }
        }

        // TMProOld's members are named only in helpers like this one, called inside a try (as TcFonts': Mono compiles a
        // method at its first call - a member a game update changed costs the fit, not the game's method)
        /// <summary>A TextMeshPro text just laid out (`fresh`: from the hook) or looked at again (its last layout's
        /// textInfo, the transform as it is now).</summary>
        static void Tmp(object o, bool fresh)
        {
            var t = o as TmpText;
            if (t == null || !t.isActiveAndEnabled || t.enableAutoSizing) return;
            if (renderMode != null && Convert.ToInt32(renderMode.GetValue(t), CultureInfo.InvariantCulture) == 0) return;   // DontRender: GetTextInfo measuring
            int id = t.GetInstanceID();
            if (fresh)
            {
                // a layout group's measuring pass (TMProOld's CalculateLayoutInputHorizontal / Vertical: the margins
                // k_LargePositiveFloat, rendered all the same): one unwrapped line in no box - not what is shown (DEF-251)
                if (Measuring(t))
                {
                    stale[id] = t;
                    if (said.Add("layout")) Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: a layout group's measuring pass (TextMesh Pro's margins " + large.ToString("0", CultureInfo.InvariantCulture) + ": one line, no box) is not measured - the first: '" + FitMath.Shown(t.text) + "' (" + Where(t) + ")");
                    return;
                }
                stale.Remove(id);
            }
            else if (stale.ContainsKey(id)) return;                    // its textInfo is the measuring pass's
            string s = t.text;
            if (string.IsNullOrEmpty(s)) return;
            bool ugui = tmpUgui != null && tmpUgui.IsInstanceOfType(t);
            bool seen = false, hidden = false;
            double l = 0, r = 0;
            float lo = 0f, hi = 0f;
            int side = 0;
            double unit = 0;                                           // screen pixels per unit of the text's own space
            TMProOld.TMP_TextInfo info = t.textInfo;
            // never fitted: a text that wraps over more lines than its own line breaks make (sized by the look); a HUD
            // TextMeshPro (outside a canvas) with word wrap on at all - its box is its pane's or the map's, which slide,
            // zoom and pan (the title cards, which may run past the screen, are one line with word wrap off)
            bool wrapped = t.enableWordWrapping && (!ugui || info == null || FitMath.Wraps(info.lineCount, s));
            float a, z, y;
            Camera cam;
            if (!wrapped && info != null && info.characterCount > 0 && Glyphs(info, out a, out z, out y) && View(t, ugui, out cam, out lo, out hi))
            {
                Transform tr = t.transform;
                l = X(cam, tr.TransformPoint(new Vector3(a, y, 0f)));     // the glyphs' own edges: no trailing letter spacing
                r = X(cam, tr.TransformPoint(new Vector3(z, y, 0f)));
                side = FitMath.Side(t.alignment.ToString());
                seen = Math.Abs(r - l) >= 1;                           // a text scaled to nothing (a pop-up's start)
                hidden = Hidden(t, ugui);
                if (side == 0 && (ugui || t.GetComponent<TMProOld.TextContainer>() != null)) unit = Unit(cam, tr, y);   // a 3D one's margins go to its TextContainer
            }
            Decide(t, t.fontSize, false, seen, hidden, wrapped, l, r, side, lo, hi, s, Rule(t, s), t.enableWordWrapping, unit, t.margin);
        }

        /// <summary>TMP's layout measuring pass: its margins are k_LargePositiveFloat (FitMath.Measuring).</summary>
        static bool Measuring(TmpText t)
        {
            if (marginWidth == null || marginHeight == null) return false;
            return FitMath.Measuring(Convert.ToDouble(marginWidth.GetValue(t), CultureInfo.InvariantCulture), Convert.ToDouble(marginHeight.GetValue(t), CultureInfo.InvariantCulture), large);
        }

        /// <summary>The visible glyphs' extent in the text's own space: the leftmost glyph edge `a`, the rightmost `z`
        /// (the glyph boxes - not the advance, which carries the letter spacing after the last letter), the middle
        /// height `y`. false: no visible glyph.</summary>
        static bool Glyphs(TMProOld.TMP_TextInfo info, out float a, out float z, out float y)
        {
            a = float.MaxValue; z = float.MinValue; y = 0f;
            TMProOld.TMP_CharacterInfo[] ci = info.characterInfo;
            if (ci == null) return false;
            int n = Math.Min(info.characterCount, ci.Length), seen = 0;
            float lowY = float.MaxValue, highY = float.MinValue;
            for (int i = 0; i < n; i++)
            {
                if (!ci[i].isVisible) continue;
                seen++;
                a = Math.Min(a, Math.Min(ci[i].bottomLeft.x, ci[i].topLeft.x));
                z = Math.Max(z, Math.Max(ci[i].topRight.x, ci[i].bottomRight.x));
                lowY = Math.Min(lowY, ci[i].bottomLeft.y);
                highY = Math.Max(highY, ci[i].topRight.y);
            }
            if (seen == 0 || !(z > a) || float.IsNaN(a) || float.IsNaN(z) || z - a > 1e7f) return false;
            y = (lowY + highY) / 2f;
            return true;
        }

        /// <summary>A text not seen now: faded out (its colour's alpha; a canvas text's inherited alpha too - a
        /// CanvasGroup's), its renderer off (a 3D TextMeshPro: the game's fades turn it off at 0), culled by its mask.
        /// A 3D TextMeshPro's canvasRenderer is never asked: the getter would add the component.</summary>
        static bool Hidden(UnityEngine.UI.Graphic g, bool inCanvas)
        {
            if (g.color.a <= 0.01f) return true;
            if (inCanvas)
            {
                CanvasRenderer cr = g.canvasRenderer;
                return cr == null || cr.cull || cr.GetInheritedAlpha() * g.color.a <= 0.01f;
            }
            var tm = g as TMProOld.TextMeshPro;
            Renderer rd = tm != null ? tm.renderer : null;
            return rd == null || !rd.enabled;
        }

        static string Where(Component c)
        {
            Transform tr = c.transform, up = tr.parent;
            return (up != null ? up.name + "/" : "") + tr.name;
        }

        static void Ui(object o)
        {
            var u = o as UnityEngine.UI.Text;
            if (u == null || !u.isActiveAndEnabled || u.resizeTextForBestFit || u.font == null) return;
            string s = u.text;
            if (string.IsNullOrEmpty(s)) return;
            bool seen = false, hidden = false, wraps = u.horizontalOverflow == HorizontalWrapMode.Wrap;
            bool wrapped = wraps && FitMath.Wraps(u.cachedTextGenerator.lineCount, s);
            double l = 0, r = 0;
            float lo = 0f, hi = 0f;
            int side = 0;
            Camera cam;
            if (!wrapped && View(u, true, out cam, out lo, out hi))
            {
                float w = u.preferredWidth;                            // its widest line unwrapped, in the box's units
                if (w > 0f)
                {
                    Rect box = u.rectTransform.rect;
                    side = FitMath.Side(u.alignment.ToString());
                    double a, z;
                    FitMath.Span(side, box.xMin, box.xMax, w, out a, out z);
                    Transform tr = u.rectTransform;
                    l = X(cam, tr.TransformPoint(new Vector3((float)a, box.center.y, 0f)));
                    r = X(cam, tr.TransformPoint(new Vector3((float)z, box.center.y, 0f)));
                    seen = Math.Abs(r - l) >= 1;
                    hidden = Hidden(u, true);
                }
            }
            Decide(u, u.fontSize, true, seen, hidden, wrapped, l, r, side, lo, hi, s, Rule(u, s), wraps, 0, Vector4.zero);   // a UI text is never moved
        }

        /// <summary>The look's override for this text: by its place first (its object and parents' names - the longest
        /// path that matches), then by the line whose text it shows (LookRuntime.Lines); null = the global scale.</summary>
        static LookRule Rule(Component c, string shown)
        {
            LookSettings look = LookRuntime.Current;
            if (look.HasPaths)
            {
                Transform tr = c.transform;
                LookRule p = look.ForPath(delegate (int i)
                {
                    Transform x = tr;
                    for (int k = 0; k < i && x != null; k++) x = x.parent;
                    return x != null ? x.name : null;
                });
                if (p != null) return p;
            }
            if (look.HasLines)
            {
                List<LineRef> refs = LookRuntime.Lines.Find(shown);
                if (refs != null) foreach (LineRef x in refs) { LookRule r = look.ForLine(x.Group, x.Key); if (r != null) return r; }
            }
            return null;
        }

        /// <summary>The screen's x range the text is seen in (lo..hi, pixels) and the camera to project with (null: a
        /// screen-space overlay canvas, whose world is the screen). false: not a screen text - a world-space canvas, a
        /// TextMeshPro the HUD camera doesn't render (it moves with the game's world), no HUD camera yet.</summary>
        static bool View(Component c, bool inCanvas, out Camera cam, out float lo, out float hi)
        {
            cam = null;
            lo = 0f;
            hi = Screen.width;
            if (inCanvas)
            {
                var g = c as UnityEngine.UI.Graphic;
                Canvas cv = g != null ? g.canvas : null;
                if (cv == null) return false;
                Canvas root = cv.rootCanvas;
                if (root == null || root.renderMode == RenderMode.WorldSpace) return false;
                if (root.renderMode == RenderMode.ScreenSpaceCamera && root.worldCamera != null) cam = root.worldCamera;
            }
            else
            {
                cam = Hud();
                if (cam == null || !cam.isActiveAndEnabled || (cam.cullingMask & (1 << c.gameObject.layer)) == 0) return false;
            }
            if (cam != null)
            {
                Rect p = cam.pixelRect;
                lo = p.xMin;
                hi = p.xMax;
            }
            return hi > lo;
        }

        static double X(Camera cam, Vector3 world) { return cam == null ? world.x : cam.WorldToScreenPoint(world).x; }

        /// <summary>Screen pixels per unit of a text's own x at its height `y` (negative: mirrored - never moved).</summary>
        static double Unit(Camera cam, Transform tr, float y)
        {
            return X(cam, tr.TransformPoint(new Vector3(1f, y, 0f))) - X(cam, tr.TransformPoint(new Vector3(0f, y, 0f)));
        }

        static Camera Hud()
        {
            if (hud != null) return hud;
            if (camsInstance == null || camsHud == null || Time.realtimeSinceStartup < hudAt) return null;
            hudAt = Time.realtimeSinceStartup + 1f;                    // looked for at most once a second until there is one
            var cams = camsInstance.GetValue(null) as UnityEngine.Object;
            hud = cams != null ? camsHud.GetValue(cams) as Camera : null;
            if (hud != null && said.Add("hud")) Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: the HUD camera '" + hud.name + "' - its texts outside a canvas (the title cards) are fitted to the screen");
            return hud;
        }

        /// <summary>The size for a text laid out at `cur`: the look's size for it (its own size times the look's scale - its
        /// override's, else the global one), and - when it was measured on the screen (`seen`: [l, r] its line, lo..hi the
        /// view) and the look's fit is on - smaller while it runs past the screen, never below the look's minimum of its own
        /// size (an override below that is the user's and stands). A text that runs past the screen at the look's size is on
        /// the overflow list until it fits there. `rule`'s wrap is put on it (and its own back when the rule goes); `wrapNow`
        /// = its wrap now. Queued for the next frame when anything changes (Apply). A size that isn't the one we set is the
        /// game's: the text's own size from then on.
        /// A centred TextMesh Pro line that runs past the screen where the game put it, near the middle (FitMath.Centres),
        /// is centred on the screen (its margins: `margin` now, `unit` = screen pixels per unit of its own x, 0 = never
        /// moved) and sized for that place - the author's ask of 2026-12-13 (DEF-253: the game puts the title cards ~1.5%
        /// left of the middle; fitted edge to edge, the right margin showed twice the left). The lines of the same card (its
        /// centred siblings) move with it (Follow). Measured as if not moved ([l, r] less our move); the move is kept until
        /// a steady measurement says otherwise, and goes when the line fits where the game put it or the fit is off.</summary>
        static void Decide(Component text, float cur, bool whole, bool seen, bool hidden, bool wrapped, double l, double r, int side, float lo, float hi, string shown, LookRule rule, bool wrapNow, double unit, Vector4 margin)
        {
            int id = text.GetInstanceID();
            Entry e;
            int ownWrap = -1, card = 0, cardOf;
            float shiftNow = 0f;                                       // our move on it now (its own units), while its margins are ours
            Vector4 ownMargin = margin;
            if (fitted.TryGetValue(id, out e) && e.Shift != 0f && SameMargin(margin, Shifted(e.OwnMargin, e.Shift))) { shiftNow = e.Shift; ownMargin = e.OwnMargin; }
            // a line of a card whose other line we centred on the screen (the same parent): centred with it
            Transform parent = text.transform.parent;
            if (parent != null && cards.TryGetValue(parent.GetInstanceID(), out cardOf) && cardOf != id) card = cardOf;
            if (e != null && Math.Abs(e.Ours - cur) > 0.001f) { ownWrap = e.OrigWrap; fitted.Remove(id); e = null; }
            if (e != null) ownWrap = e.OrigWrap;
            float orig = e != null ? e.Orig : cur;
            LookSettings look = LookRuntime.Current;
            double top = FitMath.Scaled(orig, rule != null ? rule.Scale : look.Scale, whole), low = FitMath.Lowest(orig, look.Min);
            // fitted before at this look's size: kept until a steady measurement says otherwise (not measurable now -
            // hidden, its camera off, its anchor off the screen - or still moving). A text that wraps never is (DEF-251:
            // a misfit wrapped description stayed small): it is back at the look's size.
            double target = FitMath.Keep(look.Fit, e != null, e != null ? e.Ours : 0, e != null ? e.Base : 0, top, wrapped) ? cur : top;
            // ... and so is our move: kept while the fit is on and the text doesn't wrap
            float shiftTo = shiftNow != 0f && look.Fit && !wrapped ? shiftNow : 0f;
            bool floored = false, fit = false, centred = false;
            string edges = null;
            if (wrapped) { Fits(id, shown); Unwatch(id); }
            else if (seen)
            {
                if (r < l) { double x = l; l = r; r = x; side = -side; }  // a mirrored text
                if (unit < 0) unit = 0;                                // ... never moved
                double sp = shiftNow * unit, l0 = l - sp, r0 = r - sp;   // the line where the game puts it
                double room = FitMath.Room(l0, r0, FitMath.Anchor(side, l0, r0), lo, hi);
                if (room >= 0)
                {
                    // a centred line past the screen where the game put it, near the middle - or a line of its card: centred
                    // on the screen, sized for there
                    bool centre = unit > 0 && look.Fit && (card != 0 ? FitMath.Follows(side, l0, r0, lo, hi) : FitMath.Centres(side, top, cur, room, l0, r0, lo, hi));
                    float shiftWant = 0f;
                    if (centre) { shiftWant = (float)(FitMath.CentreShift(l0, r0, lo, hi) / unit); room = FitMath.CentredRoom(l0, r0, lo, hi); }
                    double need = cur * room, fits = FitMath.Fit(top, low, cur, room, out floored);
                    if (whole) fits = FitMath.WholeIn(fits, top, low);
                    bool runs = FitMath.Runs(need, top, orig);
                    double goal = look.Fit && fits < top - 0.001 ? fits : top;
                    bool resizes = whole ? Mathf.RoundToInt((float)goal) != Mathf.RoundToInt(cur) : FitMath.Changes(goal, cur, orig);
                    bool moves = centre ? FitMath.Moves((shiftWant - shiftNow) * unit, lo, hi) : shiftNow != 0f;
                    bool onList = IsListed(id, shown);
                    // a measurement that changes something (the size, the move, the overflow list) is acted on only once it
                    // is steady - the same span on a later frame, Settle s on, and seen (not faded out): a pane sliding in,
                    // a map zooming, a title card placed while hidden are left alone until they stand still on the screen
                    if (!FitMath.Confirm(runs, onList, resizes || moves)) { if (runs) Overflowed(text, id, shown, orig, top, fits, need, floored); Unwatch(id); shiftTo = shiftNow; }
                    else if (!hidden && Steady(text, id, cur, shown, l, r, lo, hi))
                    {
                        if (runs) Overflowed(text, id, shown, orig, top, fits, need, floored); else Fits(id, shown);
                        target = goal;
                        shiftTo = moves ? shiftWant : shiftNow;
                        centred = centre;
                        if (goal < top - 0.001) { fit = true; edges = FitMath.Edges(l0, r0, lo, hi); }
                        else if (centre) edges = FitMath.Edges(l0, r0, lo, hi);
                    }
                    else if (hidden) WatchIt(text, id);                // faded out: looked at again once it shows
                }
                else if (!hidden) WatchIt(text, id);                   // its anchor off the screen: maybe sliding in
                else Unwatch(id);
            }
            // the wrap: the rule's on the text (its own remembered), or - no rule any more - its own back
            int want = rule != null ? rule.Wrap : -1, wrapSet = -1;
            if (want >= 0) { if (ownWrap < 0 && (want == 1) != wrapNow) { ownWrap = wrapNow ? 1 : 0; wrapSet = want; } else if (ownWrap >= 0 && (want == 1) != wrapNow) wrapSet = want; }
            else if (ownWrap >= 0) { if ((ownWrap == 1) != wrapNow) wrapSet = ownWrap; ownWrap = -1; }
            bool resize = whole ? Mathf.RoundToInt((float)target) != Mathf.RoundToInt(cur) : FitMath.Changes(target, cur, orig);
            bool move = Math.Abs(shiftTo - shiftNow) > 1e-5f;
            // nothing to change - unless a wrap or a move of ours is on a text the game re-sized (still to remember)
            if (!resize && wrapSet < 0 && !move && !(ownWrap >= 0 && e == null) && !(shiftNow != 0f && e == null)) return;
            pending.Add(new Change { Text = text, Id = id, Orig = orig, From = cur, To = resize ? (float)target : cur, Base = (float)top, Floored = floored, Fit = fit,
                Wrap = wrapSet, OwnWrap = ownWrap, Edges = edges, Shown = shown, ShiftFrom = shiftNow, ShiftTo = shiftTo, OwnMargin = ownMargin, Leader = card,
                Centred = centred, Moved = (float)((shiftTo - shiftNow) * unit) });
        }

        /// <summary>A text that ran past the screen at the look's size: on the overflow list, by its place (the object path
        /// from the scene's root - worked out once per text it shows) and the line it shows when the plugin served it.</summary>
        static void Overflowed(Component text, int id, string shown, double orig, double top, double fits, double need, bool floored)
        {
            Listed s;
            if (!listed.TryGetValue(id, out s) || s.Text != shown) { s = new Listed { Text = shown, Path = PathOf(text.transform) }; listed[id] = s; }
            List<LineRef> refs = LookRuntime.Lines.Find(shown);
            LineRef line = refs != null && refs.Count > 0 ? refs[0] : null;
            LookRuntime.Overflows.Put(s.Path, line != null ? line.Group : null, line != null ? line.Key : null, shown, orig, top, fits, need, floored);
        }

        /// <summary>The text fits at the look's size now: off the overflow list.</summary>
        static void Fits(int id, string shown)
        {
            Listed s;
            if (!listed.TryGetValue(id, out s) || s.Text != shown) return;
            LookRuntime.Overflows.Drop(s.Path, shown);
            listed.Remove(id);
        }

        static bool IsListed(int id, string shown)
        {
            Listed s;
            return listed.TryGetValue(id, out s) && s.Text == shown;
        }

        /// <summary>Is this measurement steady - the same span and view (FitMath.Same) at the same size and text as
        /// one taken on an earlier frame at least Settle s ago? Until it is, the text is watched (looked at again every
        /// WatchEvery s - a pane that slides doesn't lay its texts out again) and nothing is changed.</summary>
        static bool Steady(Component text, int id, float cur, string shown, double l, double r, float lo, float hi)
        {
            float now = Time.realtimeSinceStartup;
            int frame = Time.frameCount;
            Sample s;
            if (samples.TryGetValue(id, out s) && s.Shown == shown && FitMath.Same(s.Cur, s.L, s.R, s.Lo, s.Hi, cur, l, r, lo, hi))
            {
                if (frame != s.Frame && now - s.At >= FitMath.Settle) { Unwatch(id); return true; }
            }
            else samples[id] = new Sample { At = now, Frame = frame, Cur = cur, Shown = shown, L = l, R = r, Lo = lo, Hi = hi };
            WatchIt(text, id);
            return false;
        }

        static void WatchIt(UnityEngine.Object text, int id)
        {
            if (!watched.ContainsKey(id)) watched[id] = new Watched { Text = text, Until = Time.realtimeSinceStartup + WatchFor };
        }

        static void Unwatch(int id)
        {
            samples.Remove(id);
            watched.Remove(id);
        }

        /// <summary>An object's place: its and its parents' names from the scene's root, "/"-separated.</summary>
        static string PathOf(Transform t)
        {
            var names = new List<string>();
            for (Transform x = t; x != null && names.Count < 32; x = x.parent) names.Add(x.name);
            names.Reverse();
            return string.Join("/", names.ToArray());
        }

        static void Say(Change c)
        {
            var text = c.Text as Component;
            if (quiet || text == null) return;
            float orig = c.Orig, to = c.To;
            string shown = c.Shown, edges = c.Edges ?? "";
            bool floored = c.Floored, smaller = c.Fit && to < c.From;
            string where = Where(text);
            if (!said.Add(where + "\n" + shown)) return;
            if (++logged > MaxSaid)
            {
                quiet = true;
                Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: more texts made smaller - not logged any more");
                return;
            }
            // the move, if any: how far and which way on the screen
            string moved = c.Centred ? "centred on the screen" + (c.Leader != 0 ? " with its card's line" : "") + " (" + Mathf.RoundToInt(Math.Abs(c.Moved))
                + " px " + (c.Moved >= 0 ? "right" : "left") + ")" : "";
            if (!smaller && c.Leader != 0) { Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: '" + FitMath.Shown(shown) + "' (" + where + ") " + moved); return; }
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: '" + FitMath.Shown(shown) + "' (" + where + ") ran past the screen's "
                + (edges.Length > 0 ? edges : "edge") + (c.Centred ? " where the game puts it" : "") + " - "
                + (smaller ? "size " + orig.ToString("0.##", CultureInfo.InvariantCulture) + " -> " + to.ToString("0.##", CultureInfo.InvariantCulture)
                    + " (" + Mathf.RoundToInt(100f * to / orig) + "%)" + (floored ? ", the smallest it gets: still too wide" : "") : "its size kept")
                + (moved.Length > 0 ? ", " + moved : ""));
        }

        /// <summary>Every frame (TcAdapter's Init / Tick): Ukrainian selected or the look reloaded - every text laid out
        /// again (Relayout: each gets the look's size); the queued sizes set; the texts fitted below their look size looked
        /// at again every Again s; Ukrainian unselected - each text we changed back at its own size.</summary>
        public static void Frame()
        {
            try
            {
                bool on = On;
                if (wasOn && !on) Restore();
                bool relayout = on && ((!wasOn && !LookRuntime.Current.Plain) || (wasOn && lookSeen != LookRuntime.Version));
                lookSeen = LookRuntime.Version;
                wasOn = on;
                if (!on) { pending.Clear(); return; }
                if (relayout) Relayout();
                float now = Time.realtimeSinceStartup;
                if (pending.Count > 0) { Apply(); againAt = now + Again; return; }   // laid out again first, then looked at
                if (now >= sweepAt) { sweepAt = now + Sweep; Forget(); }
                if (watched.Count > 0 && now >= watchAt)
                {
                    watchAt = now + WatchEvery;
                    busy = true;
                    try
                    {
                        var again = new List<KeyValuePair<int, Watched>>(watched);
                        foreach (KeyValuePair<int, Watched> w in again)
                        {
                            if (w.Value.Text == null || now > w.Value.Until) { Unwatch(w.Key); continue; }   // gone, or never still
                            Look(w.Value.Text);
                        }
                    }
                    finally { busy = false; }
                }
                if (fitted.Count == 0 || now < againAt) return;
                againAt = now + Again;
                busy = true;
                try
                {
                    var again = new List<UnityEngine.Object>();
                    foreach (Entry e in fitted.Values) if (e.Ours < e.Base - 0.001f || (e.Shift != 0f && e.Leader == 0)) again.Add(e.Text);
                    foreach (UnityEngine.Object t in again) if (t != null) Look(t);
                }
                finally { busy = false; }
            }
            catch (Exception e) { Once("frame", "the texts made smaller: " + e); }
        }

        /// <summary>The texts destroyed since (a scene unloaded): forgotten.</summary>
        static void Forget()
        {
            var gone = new List<int>();
            foreach (KeyValuePair<int, Entry> kv in fitted) if (kv.Value.Text == null) gone.Add(kv.Key);
            foreach (int id in gone) fitted.Remove(id);
            gone.Clear();
            foreach (KeyValuePair<int, UnityEngine.Object> kv in stale) if (kv.Value == null) gone.Add(kv.Key);
            foreach (int id in gone) stale.Remove(id);
            gone.Clear();
            foreach (KeyValuePair<int, int> kv in cards) if (!fitted.ContainsKey(kv.Value)) gone.Add(kv.Key);   // its line gone
            foreach (int id in gone) cards.Remove(id);
        }

        /// <summary>Every text the game shows now laid out again: each gets the look's size (and the fit) in the hooks.</summary>
        static void Relayout()
        {
            int n = 0;
            try
            {
                foreach (UnityEngine.Object o in UnityEngine.Object.FindObjectsByType(typeof(TmpText), FindObjectsSortMode.None))
                {
                    var t = o as TmpText;
                    if (t == null) continue;
                    t.havePropertiesChanged = true;
                    t.SetVerticesDirty();
                    n++;
                }
            }
            catch (Exception e) { Once("relayout-tmp", "the texts laid out again (TextMesh Pro): " + e); }
            try
            {
                foreach (UnityEngine.Object o in UnityEngine.Object.FindObjectsByType(typeof(UnityEngine.UI.Text), FindObjectsSortMode.None))
                {
                    var u = o as UnityEngine.UI.Text;
                    if (u == null) continue;
                    u.SetVerticesDirty();
                    n++;
                }
            }
            catch (Exception e) { Once("relayout-ui", "the texts laid out again (the UI texts): " + e); }
            Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: the look applied - " + n + " text(s) laid out again (" + LookRuntime.Current.Summary() + ")");
        }

        static void Look(UnityEngine.Object o)
        {
            var t = o as TmpText;
            if (t != null) { if (!t.havePropertiesChanged) Tmp(t, false); return; }    // to be laid out again: measured then
            Ui(o);
        }

        /// <summary>The queued sizes (and wraps) set; a text is remembered (its own size, ours, the look's, its own wrap) only
        /// once a size or wrap of ours is really on it - what Restore puts back is what is there.</summary>
        static void Apply()
        {
            Change[] now = pending.ToArray();
            pending.Clear();
            foreach (Change c in now)
            {
                if (c.Text == null) continue;                                        // destroyed
                if (Math.Abs(c.To - c.From) > 0.0001f && !Set(c.Text, c.From, c.To)) continue;   // the game set a size since: its own
                if (c.Wrap >= 0) SetWrap(c.Text, c.Wrap == 1);
                // the move: its margins, if they are still what we measured (else the game's own - no move of ours on it)
                float shift = c.ShiftFrom;
                if (Math.Abs(c.ShiftTo - c.ShiftFrom) > 1e-6f) shift = SetMargin(c.Text, Shifted(c.OwnMargin, c.ShiftFrom), Shifted(c.OwnMargin, c.ShiftTo)) ? c.ShiftTo : 0f;
                Card(c.Text, c.Id, c.Leader == 0 && shift != 0f);
                if (Math.Abs(c.To - c.Orig) <= 0.001f && c.OwnWrap < 0 && shift == 0f) { fitted.Remove(c.Id); continue; }   // nothing of ours left on it
                fitted[c.Id] = new Entry { Text = c.Text, Orig = c.Orig, Ours = c.To, Base = c.Base, OrigWrap = c.OwnWrap, Shift = shift, OwnMargin = c.OwnMargin, Leader = c.Leader };
                if ((c.Fit && c.To < c.From) || (c.Centred && shift != c.ShiftFrom)) Say(c);
            }
        }

        /// <summary>The size `to`, if the text's size is still `from` (a size the game set since stands).</summary>
        static bool Set(UnityEngine.Object o, float from, float to)
        {
            var t = o as TmpText;
            if (t != null)
            {
                if (Math.Abs(t.fontSize - from) > 0.001f) return false;
                t.fontSize = to;
                return true;
            }
            var u = o as UnityEngine.UI.Text;
            if (u == null || u.fontSize != Mathf.RoundToInt(from)) return false;
            u.fontSize = Mathf.RoundToInt(to);
            return true;
        }

        /// <summary>A text's wrap: TextMesh Pro's word wrapping, a UI text's horizontal wrap (else it overflows its box).</summary>
        static void SetWrap(UnityEngine.Object o, bool on)
        {
            var t = o as TmpText;
            if (t != null) { t.enableWordWrapping = on; return; }
            var u = o as UnityEngine.UI.Text;
            if (u != null) u.horizontalOverflow = on ? HorizontalWrapMode.Wrap : HorizontalWrapMode.Overflow;
        }

        /// <summary>A text's margins with our move of `d` (its own units): the line moves right by d, its width kept.</summary>
        static Vector4 Shifted(Vector4 m, float d) { return new Vector4(m.x + d, m.y, m.z - d, m.w); }

        static bool SameMargin(Vector4 a, Vector4 b)
        {
            return Math.Abs(a.x - b.x) < 1e-4f && Math.Abs(a.y - b.y) < 1e-4f && Math.Abs(a.z - b.z) < 1e-4f && Math.Abs(a.w - b.w) < 1e-4f;
        }

        /// <summary>The margins `to`, if the text's margins are still `from` (margins the game set since stand).</summary>
        static bool SetMargin(UnityEngine.Object o, Vector4 from, Vector4 to)
        {
            var t = o as TmpText;
            if (t == null || !SameMargin(t.margin, from)) return false;
            t.margin = to;
            return true;
        }

        /// <summary>A card's line centred on the screen by us (`leads`) or not any more: the card (its parent) remembered,
        /// and its other lines looked at again - centred with it, or back where the game puts them.</summary>
        static void Card(UnityEngine.Object o, int id, bool leads)
        {
            var text = o as Component;
            Transform p = text != null ? text.transform.parent : null;
            if (p == null) return;
            int pid = p.GetInstanceID(), was;
            bool has = cards.TryGetValue(pid, out was);
            if (leads ? has : !(has && was == id)) return;             // led already (by it or another line), or never by it
            if (leads) cards[pid] = id; else cards.Remove(pid);
            for (int i = 0; i < p.childCount; i++)
            {
                var t = p.GetChild(i).GetComponent<TmpText>();
                if (t != null && t.GetInstanceID() != id) WatchIt(t, t.GetInstanceID());
            }
        }

        static void Restore()
        {
            pending.Clear();
            samples.Clear();
            watched.Clear();
            stale.Clear();
            cards.Clear();
            int n = 0, moved = 0;
            foreach (Entry e in fitted.Values)
            {
                if (e.Text == null) continue;
                try
                {
                    if (Math.Abs(e.Ours - e.Orig) > 0.0001f && Set(e.Text, e.Ours, e.Orig)) n++;
                    if (e.OrigWrap >= 0) SetWrap(e.Text, e.OrigWrap == 1);
                    if (e.Shift != 0f && SetMargin(e.Text, Shifted(e.OwnMargin, e.Shift), e.OwnMargin)) moved++;
                }
                catch (Exception x) { Once("restore", "a text's own size back: " + x); }
            }
            fitted.Clear();
            if (n + moved > 0) Plugin.Log.LogInfo("LocaForge.Locale: Team Cherry fit: Ukrainian unselected - " + n + " text(s) we sized are back at their own size"
                + (moved > 0 ? ", " + moved + " moved back where the game puts them" : ""));
        }
    }

    // ---- the pure fit math (no Unity: test/tc-fonts.test.mjs compiles it with csc and runs it) ----

    /// <summary>TcFit's arithmetic. A text's line as laid out at its size now is the screen span [left, right] (pixels);
    /// another size scales it about its alignment point (the left end, the middle or the right end) - so the size that
    /// fits is the size now times the room the screen leaves on the side that runs out first.</summary>
    internal static class FitMath
    {
        /// <summary>Never below this share of the text's own size (the author's brief: about 55%).</summary>
        public const double Floor = 0.55;
        /// <summary>The text is kept this share of the screen's width inside each edge.</summary>
        public const double Edge = 0.02;
        /// <summary>A size within this share of the text's own size of the one now is no change (the layout is linear in
        /// the size only to within rounding: no churn).</summary>
        public const double Still = 0.01;

        /// <summary>The side of an alignment by its name (TMProOld's TextAlignmentOptions, UGUI's TextAnchor): -1 left
        /// ("...Left", "...Justified", "...Flush": a justified single line sits on the left), 1 right, 0 the middle.</summary>
        public static int Side(string alignment)
        {
            string a = alignment ?? "";
            if (a.IndexOf("Right", StringComparison.Ordinal) >= 0) return 1;
            if (a.IndexOf("Left", StringComparison.Ordinal) >= 0 || a.IndexOf("Justified", StringComparison.Ordinal) >= 0 || a.IndexOf("Flush", StringComparison.Ordinal) >= 0) return -1;
            return 0;
        }

        /// <summary>The point a span shrinks about: its left end, its middle or its right end.</summary>
        public static double Anchor(int side, double left, double right)
        {
            return side < 0 ? left : side > 0 ? right : (left + right) / 2;
        }

        /// <summary>A line `width` wide in a box [boxMin, boxMax] by its alignment's side (UGUI's Text: no margins; a
        /// line wider than the box overflows it on the side away from the alignment, both sides when centred).</summary>
        public static void Span(int side, double boxMin, double boxMax, double width, out double left, out double right)
        {
            if (side < 0) { left = boxMin; right = boxMin + width; }
            else if (side > 0) { left = boxMax - width; right = boxMax; }
            else { double c = (boxMin + boxMax) / 2; left = c - width / 2; right = c + width / 2; }
        }

        /// <summary>How much the span may grow (&gt; 1) or must shrink (&lt; 1) about `anchor` to stay Edge inside the view
        /// [viewMin, viewMax]; PositiveInfinity = nothing limits it. -1 = not ours to fit: no view, or the anchor itself
        /// is not inside (a text placed at or past the edge on purpose, a pane sliding in).</summary>
        public static double Room(double left, double right, double anchor, double viewMin, double viewMax)
        {
            double w = viewMax - viewMin;
            if (!(w > 0) || double.IsNaN(left) || double.IsNaN(right) || double.IsNaN(anchor)) return -1;
            double lo = viewMin + Edge * w, hi = viewMax - Edge * w;
            if (anchor < lo || anchor > hi) return -1;
            double k = double.PositiveInfinity;
            if (left < anchor) k = Math.Min(k, (anchor - lo) / (anchor - left));
            if (right > anchor) k = Math.Min(k, (hi - anchor) / (right - anchor));
            return k;
        }

        /// <summary>A centred line is moved to the screen's middle only when the game put it this near (a share of the
        /// view's width): the title cards sit ~1.5% left of the middle (DEF-253); a text in a side pane is never moved.</summary>
        public const double Near = 0.05;

        /// <summary>Is a centred line [left, right] (side 0) to be centred on the screen? Only when it runs past the edge
        /// band where the game put it - the room there (`room`, from Room) too small for the look's size `top` at the size
        /// now `cur` - and the game put it near the middle (Near). The author's ask (2026-12-13): a fitted title with a
        /// wider margin on the right than on the left.</summary>
        public static bool Centres(int side, double top, double cur, double room, double left, double right, double viewMin, double viewMax)
        {
            double w = viewMax - viewMin;
            if (side != 0 || !(room >= 0) || !(top > 0) || !(cur > 0) || !(w > 0)) return false;
            return cur * room < top - 1e-3 && Math.Abs(CentreShift(left, right, viewMin, viewMax)) <= Near * w;
        }

        /// <summary>Is a line [left, right] of a card whose other line is centred on the screen centred with it? A centred
        /// one (side 0) the game put near the middle (Near) - the card's lines stay one above the other.</summary>
        public static bool Follows(int side, double left, double right, double viewMin, double viewMax)
        {
            double w = viewMax - viewMin;
            return side == 0 && w > 0 && Math.Abs(CentreShift(left, right, viewMin, viewMax)) <= Near * w;
        }

        /// <summary>The room a line [left, right] has once moved to the middle of the view (its width kept): the same on
        /// both sides.</summary>
        public static double CentredRoom(double left, double right, double viewMin, double viewMax)
        {
            double c = (viewMin + viewMax) / 2, half = Math.Abs(right - left) / 2;
            return Room(c - half, c + half, c, viewMin, viewMax);
        }

        /// <summary>How far (pixels, + = right) a line [left, right] moves to sit in the middle of the view.</summary>
        public static double CentreShift(double left, double right, double viewMin, double viewMax)
        {
            return (viewMin + viewMax) / 2 - (left + right) / 2;
        }

        /// <summary>Is a move of `px` pixels a change - more than SteadyTol of the view (within it the line stands still)?</summary>
        public static bool Moves(double px, double viewMin, double viewMax)
        {
            return Math.Abs(px) > SteadyTol * (viewMax - viewMin);
        }

        /// <summary>The size a text should have: the largest that fits (the size now `cur` times `room`), never above its
        /// own size `orig` (only shrink), never below Floor of it (`floored`: it doesn't fit even there). A room below 0
        /// (not ours to fit) keeps the size now. (Fit with the text's own size as the top and Floor as the minimum.)</summary>
        public static double Target(double orig, double cur, double room, out bool floored)
        {
            return Fit(orig, orig * Floor, cur, room, out floored);
        }

        /// <summary>The look in the game: the size that fits (the size now `cur` times `room`), never above `top` (the
        /// look's size for the text) and never below `floor` (the look's minimum of its own size - or `top`, when an
        /// override put it lower: the user's size stands); `floored`: it doesn't fit even there. A room below 0 (not ours
        /// to fit) keeps the size now.</summary>
        public static double Fit(double top, double floor, double cur, double room, out bool floored)
        {
            floored = false;
            if (!(room >= 0) || !(top > 0) || !(cur > 0)) return cur;
            double fits = cur * room;
            if (fits >= top) return top;
            double f = Math.Min(floor, top);
            if (fits < f) { floored = true; return f; }
            return fits;
        }

        /// <summary>The look's size for a text of its own size `orig`: times `scale` (the look's, or one text's
        /// override); a whole size (UGUI's Text) rounded, at least 1.</summary>
        public static double Scaled(double orig, double scale, bool whole)
        {
            double v = orig * scale;
            return whole ? Math.Max(1, Math.Round(v, MidpointRounding.AwayFromZero)) : v;
        }

        /// <summary>The look's minimum for a text of its own size `orig` (`min`: a share of it).</summary>
        public static double Lowest(double orig, double min) { return orig * min; }

        /// <summary>Does a text run past the screen at the look's size `top` - the size it fits at (`need`) is smaller by
        /// more than Still of its own size `orig`? (The overflow list's test.)</summary>
        public static bool Runs(double need, double top, double orig)
        {
            return need < top - Still * orig;
        }

        /// <summary>Is `target` a change from `cur` (orig = the text's own size)?</summary>
        public static bool Changes(double target, double cur, double orig)
        {
            return Math.Abs(target - cur) > Still * orig;
        }

        /// <summary>A measurement is acted on once the same one comes again this much later (s), on another frame.</summary>
        public const double Settle = 0.1;
        /// <summary>... the same: each end of the span within this share of the view's width (0.2%: 4 px of 2048).</summary>
        public const double SteadyTol = 0.002;

        /// <summary>Two measurements of a text the same: the same size, the same view, each end of the span within
        /// SteadyTol of the view's width - the text stands still on the screen (a pane sliding in, a map zooming, an
        /// animated title card move further between two looks).</summary>
        public static bool Same(double curA, double leftA, double rightA, double viewMinA, double viewMaxA, double curB, double leftB, double rightB, double viewMinB, double viewMaxB)
        {
            double w = viewMaxA - viewMinA;
            if (!(w > 0) || double.IsNaN(leftA) || double.IsNaN(rightA) || double.IsNaN(leftB) || double.IsNaN(rightB)) return false;
            if (Math.Abs(curA - curB) > 1e-4 * Math.Max(1, Math.Abs(curA))) return false;
            if (Math.Abs(viewMinA - viewMinB) > 0.5 || Math.Abs(viewMaxA - viewMaxB) > 0.5) return false;
            double tol = SteadyTol * w;
            return Math.Abs(leftA - leftB) <= tol && Math.Abs(rightA - rightB) <= tol;
        }

        /// <summary>TextMesh Pro's layout measuring pass (TMProOld's CalculateLayoutInputHorizontal / Vertical lay the
        /// text out with a margin of k_LargePositiveFloat - one line, no box - and render it all the same): not what is
        /// shown, never measured.</summary>
        public static bool Measuring(double marginWidth, double marginHeight, double large)
        {
            if (!(large > 0)) return false;
            return marginWidth >= large * 0.5 || marginHeight >= large * 0.5;
        }

        /// <summary>A text made smaller earlier keeps its size while it can't be measured steadily: the fit on, ours
        /// (`fitted`) below the look's size it was fitted from (`baseSize`), that look's size still `top` - and never a
        /// text that wraps (it goes back to the look's size).</summary>
        public static bool Keep(bool fitOn, bool fitted, double ours, double baseSize, double top, bool wrapped)
        {
            return fitOn && fitted && !wrapped && ours < baseSize - 0.001 && Math.Abs(baseSize - top) < 0.001;
        }

        /// <summary>Does a measurement change something - the size, or the text on / off the overflow list - and so
        /// wait until it is steady?</summary>
        public static bool Confirm(bool runs, bool listed, bool resizes)
        {
            return resizes || runs != listed;
        }

        /// <summary>A whole size (UGUI's Text): the whole size at or below `target` (it must fit), never below Floor of
        /// `orig` (rounded up), never above `orig`.</summary>
        public static int Whole(double target, int orig)
        {
            return WholeIn(target, orig, orig * Floor);
        }

        /// <summary>A whole size within the look's: at or below `target`, never below `floor` (rounded up; `top` when
        /// that is lower) nor above `top`, at least 1.</summary>
        public static int WholeIn(double target, double top, double floor)
        {
            int hi = (int)Math.Floor(top + 1e-9), lo = (int)Math.Ceiling(Math.Min(floor, top) - 1e-9), t = (int)Math.Floor(target + 1e-9);
            if (t < lo) t = lo;
            if (t > hi) t = hi;
            return Math.Max(1, t);
        }

        /// <summary>The text wrapped: laid out on more lines than its own line breaks make.</summary>
        public static bool Wraps(int lines, string text)
        {
            int own = 1;
            if (text != null) foreach (char c in text) if (c == '\n') own++;
            return lines > own;
        }

        /// <summary>The edge(s) the span passes (Edge inside the view): "left edge", "right edge", "edges", or "".</summary>
        public static string Edges(double left, double right, double viewMin, double viewMax)
        {
            double w = viewMax - viewMin;
            bool a = left < viewMin + Edge * w, b = right > viewMax - Edge * w;
            return a && b ? "edges" : a ? "left edge" : b ? "right edge" : "";
        }

        /// <summary>A text for the log: one line (its line breaks " | "), at most 60 characters.</summary>
        public static string Shown(string text)
        {
            string s = (text ?? "").Replace("\r\n", "\n").Replace('\r', '\n').Trim().Replace("\n", " | ");
            return s.Length > 60 ? s.Substring(0, 57) + "..." : s;
        }
    }
    // ---- end of the pure fit math ----
#endif
}
