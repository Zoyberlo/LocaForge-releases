#!/usr/bin/env python3
# Diagnose a Unity game's assets and auto-generate a draft extraction config.
# Usage: python diagnose_unity.py "<_Data dir>" <source_locale> <report.json> <config.json>
# Writes a human/AI-readable report (what's inside) + a best-effort config draft for extract_unity.py.
import sys, os, re, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # find sibling unity_common.py (bundled/embeddable Python doesn't add the script dir)
from unity_common import (asset_files, asset_units, load_unit, textasset_text, is_lang, LayoutTable, mb_names_nodes,
                          game_code, generate_layouts, script_classes, dump_json, emit_result)
from raw_lang import lang_base

KEY_HINTS = ("key", "id", "term", "name")
VAL_HINTS = ("value", "text", "localized", "string", "content", "translation", "label")

def looks_csv_loc(first_line):
    # the extraction's own header rule (extract_unity is_lang_header): a code like tr / ar / th, or en_US, counts too —
    # the draft config lacked textasset-csv for such tables (inventory 19 #4)
    # but not "ID" / "No" (Indonesian / Norwegian by code): a table's key and number columns, `No,ID,Name,Hp` (review 8)
    parts = [p.strip().strip('"') for p in first_line.split(",")]
    return len(parts) >= 2 and sum(1 for p in parts if p.lower() not in ("id", "no") and (lang_base(p) or is_lang(p))) >= 2

def main():
    data_dir, source, report_out, config_out = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
    # data.unity3d is read in place, one inner file at a time; one that can't be (encrypted) is skipped — loading it
    # whole can take tens of GB (extract_unity gates that path by free RAM, a diagnosis never takes the risk)
    files, _, whole = asset_units(asset_files(data_dir))
    for f in whole: sys.stderr.write(f"[diagnose] skipped {os.path.basename(f)}: can't be read in place\n")
    total = len(files)
    # Release builds strip type trees → layouts generated from the game's code (Mono or IL2CPP), all classes at once
    # in throwaway processes: the .NET generator can crash or hang on a class (PEAK's VisualTreeAsset killed this tool).
    rows = generate_layouts(data_dir, script_classes(files, data_dir), keep=lambda r: True)[0] if game_code(data_dir)[0] else {}
    trees = LayoutTable(rows)
    has_gen = trees.available()
    sys.stderr.write(f"[diagnose] type-tree generator: {'yes' if has_gen else 'no'}\n")
    print(f"PROGRESS 0 {total}", flush=True)

    types = collections.Counter()
    textassets = []                      # {name,size,first}
    sigs = {}                            # frozenset(fields) -> {count, sample, listFields, sampleTT}
    for i, f in enumerate(files):
        try: env = load_unit(f, data_dir)
        except Exception:
            if i % 5 == 0: print(f"PROGRESS {i+1} {total}", flush=True)
            continue
        for obj in env.objects:
            tn = obj.type.name; types[tn] += 1
            # every TextAsset, only its head kept: the first 200 in file order were all that was read, so a table past
            # them was never offered as a csv / json strategy nor listed (inventory 19)
            if tn == "TextAsset":
                nm, txt = textasset_text(obj)
                if txt:
                    textassets.append({"name": nm, "size": len(txt), "first": txt[:120].replace("\n", " ").replace("\r", "")})
            elif tn == "MonoBehaviour":
                flds, nodes, sc = mb_names_nodes(obj, trees if has_gen else None)
                names = tuple(sorted(flds))
                if not names: continue
                rec = sigs.get(names)
                if rec is None:
                    rec = {"count": 0, "fields": list(names), "listFields": [], "sampleName": ""}
                    sigs[names] = rec
                    try:
                        tt = trees.read(obj, *sc) if nodes else obj.read_typetree()
                        if tt is None: raise ValueError("generated type tree does not fit")
                        rec["sampleName"] = tt.get("m_Name", "")
                        rec["listFields"] = [k for k, v in tt.items() if isinstance(v, list) and v and isinstance(v[0], dict)]
                        rec["_sampleTT"] = tt
                    except Exception:
                        pass
                rec["count"] += 1
        if i % 5 == 0: print(f"PROGRESS {i+1} {total}", flush=True)
    print(f"PROGRESS {total} {total}", flush=True)

    sig_list = sorted(sigs.values(), key=lambda r: -r["count"])
    report = {
        "types": dict(types.most_common()),
        "textAssets": sorted(textassets, key=lambda t: -t["size"])[:60],
        "monoBehaviourSignatures": [{"count": s["count"], "sampleName": s["sampleName"], "listFields": s["listFields"], "fields": s["fields"]} for s in sig_list[:40]],
    }

    # ---- auto-generate a draft config ----
    strategies = []
    if any("m_TableData" in s["fields"] and "m_LocaleId" in s["fields"] for s in sig_list):
        strategies.append({"type": "unity-localization"})
    if any(("mTerms" in s["fields"] and "mLanguages" in s["fields"]) or "mSource" in s["fields"] for s in sig_list):
        strategies.append({"type": "i2"})                 # mSource: I2 >= 2.8 LanguageSourceAsset
    if any("conversations" in s["fields"] and "actors" in s["fields"] for s in sig_list):
        strategies.append({"type": "dialogue-system"})
    if any("m_fieldValues" in s["fields"] and "m_languageKeys" in s["fields"] for s in sig_list):
        strategies.append({"type": "text-table"})                # Pixel Crushers Text Table
    if any("_stringTable" in s["fields"] and "_LocaleCode" in s["fields"] for s in sig_list):
        strategies.append({"type": "yarn-spinner"})              # Yarn Spinner's Localization string tables
    if any("fsm" in s["fields"] for s in sig_list):
        strategies.append({"type": "playmaker"})                 # PlayMaker FSMs: their string parameters as field text
    if any(("itemId" in s["fields"] and "indentLevel" in s["fields"]) or
           ("nameText" in s["fields"] and "nameColor" in s["fields"] and "portraits" in s["fields"]) for s in sig_list):
        strategies.append({"type": "fungus"})                    # Fungus flowchart commands / characters (extract_unity fungus_kind)
    csv_names = [t["name"] for t in textassets if looks_csv_loc(t["first"])]
    json_names = [t["name"] for t in textassets if t["first"].lstrip().startswith("{") and ":" in t["first"]
                  and (any(k in t["name"].lower() for k in ("local", "lang", "string", "i18n", "text"))
                       or re.search(r"(?:^|[^a-z])en(?:[^a-z]|$)", t["name"].lower()))]   # "en" as a word: not "BlendEnvData"
    if csv_names: strategies.append({"type": "textasset-csv", "names": sorted(set(csv_names))})
    if json_names: strategies.append({"type": "textasset-json", "names": sorted(set(json_names)), "mode": "flat"})

    # custom MonoBehaviour guess (only if nothing structured found)
    if not strategies:
        for s in sig_list:
            tt = s.get("_sampleTT")
            if not tt: continue
            for lf in s["listFields"]:
                items = tt.get(lf) or []
                if not items or not isinstance(items[0], dict): continue
                it = items[0]
                str_fields = [k for k, v in it.items() if isinstance(v, str)]
                key_f = next((k for k in it if any(h in k.lower() for h in KEY_HINTS)), None) or (str_fields[0] if str_fields else None)
                val_f = next((k for k in it if any(h in k.lower() for h in VAL_HINTS)), None) or (str_fields[1] if len(str_fields) > 1 else None)
                if key_f and val_f and key_f != val_f:
                    strategies.append({"type": "monobehaviour", "entriesField": lf, "keyField": key_f, "valueField": val_f,
                                       "_note": f"AUTO-GUESS from '{s['sampleName']}' — verify keyField/valueField"})
                    break
            if strategies: break

    config = {"source": source, "auto_generated": True, "useGenerator": has_gen,
              "strategies": strategies or [{"type": "unity-localization"}, {"type": "i2"}, {"type": "dialogue-system"},
                                           {"type": "text-table"}, {"type": "fungus"}, {"type": "yarn-spinner"},
                                           {"type": "playmaker"}, {"type": "textasset-csv"}]}   # = extract_unity.py's default

    for p, data in ((report_out, report), (config_out, config)):
        dump_json(data, p, indent=2)
    emit_result({"strategies": [s["type"] for s in config["strategies"]], "signatures": len(sig_list), "textAssets": len(textassets)})

if __name__ == "__main__":
    main()
