#!/usr/bin/env python3
# Find candidate DECRYPTION KEYS in an IL2CPP Unity game. Per the research ("Вилучення тексту з Unity ігор"),
# hardcoded keys (AES passwords, XOR constants, IVs, "Local-" prefixes) very often survive as PLAIN string
# literals in global-metadata.dat and GameAssembly.dll. We raw-scan those for printable runs and surface the
# key-looking ones (hex / high-entropy 16-24-32-char / keyword), filtering out .NET & TLS noise. Version-
# independent and dependency-free (no Il2CppDumper / .NET runtime needed).
#
# The user reviews the candidates; once the right one is found, plug it into a `script`-strategy decrypt (see
# docs/EXTRACTION-CONFIG.md) or "unityCnKey". If the metadata is ENCRYPTED (magic wrong / whole file high
# entropy), keys aren't plaintext → use runtime capture (the "Capture text at runtime" card) instead.
# Usage: python il2cpp_keys.py <game_dir> <data_dir>
# Emits: PROGRESS <d> <t>  and  RESULT {candidates, cryptoHints, strings, obfuscated, encrypted}
import sys, os, re, json, math, glob, collections

RESULT_BEGIN = "@@LF_RESULT@@"; RESULT_END = "@@LF_END@@"
def emit_result(obj):
    sys.stdout.write("\n" + RESULT_BEGIN + json.dumps(obj) + RESULT_END + "\n"); sys.stdout.flush()

META_MAGIC = bytes([0xAF, 0x1B, 0xB1, 0xFA])
MAX_SCAN = 300 * 1024 * 1024   # cap GameAssembly.dll scan

PRINTABLE = re.compile(rb"[\x20-\x7e]{5,200}")
KW = re.compile(r"key|aes|password|passwd|secret|crypt|decrypt|encrypt|salt|nonce|token|cipher|Local-|xor", re.I)
# .NET / TLS / framework noise to drop from keyword hits (cipher-suite names, type ids, getters, namespaces).
SYSNOISE = re.compile(r"^(TLS_|SSL_|System\.|Mono\.|Microsoft\.|Unity|get_|set_|add_|remove_)|::|WITH_AES|_SHA\d|_GCM|_CBC|_CCM|_MD5|EncryptionParameters|EncryptedData|Cipher(Suite|Mode|Algorithm)")

def shannon(s):
    if not s: return 0.0
    c = collections.Counter(s); n = len(s)
    return -sum((v / n) * math.log2(v / n) for v in c.values())

HEX = re.compile(r"[0-9a-fA-F]{16}|[0-9a-fA-F]{32}|[0-9a-fA-F]{64}")
HEX_RARE = 24   # a length with ≤ this many hex strings is plausibly a key; more ⇒ hashes/GUIDs → summarize only

IDENT = re.compile(r"[<>_.A-Za-z][<>_.A-Za-z0-9]*")   # a C# member/type name — NOT a key

def char_classes(s):
    return (any(c.islower() for c in s) + any(c.isupper() for c in s)
            + any(c.isdigit() for c in s) + any(not c.isalnum() for c in s))

def classify_named(s):
    """A NON-hex candidate (hex is handled separately — content hashes/GUIDs flood it). Kept STRICT so C#
    field/type names (identifiers) don't drown out the real keys."""
    if not s or len(s) > 200 or " " in s or SYSNOISE.search(s): return None
    ident = bool(IDENT.fullmatch(s))
    if re.match(r"(Local-|key[:=]|aeskey|iv[:=]|salt[:=]|password[:=])", s, re.I) and not ident:
        return ("key-prefixed literal", 2)
    if ident: return None                                    # plain identifier → skip (field/type name)
    # High-entropy base64 (real keys), NOT a low-entropy type name. char_classes≥3 rules out pure-letter names.
    if re.fullmatch(r"[A-Za-z0-9+/]{24,64}={0,2}", s) and shannon(s) > 4.4 and char_classes(s) >= 3:
        return ("base64-ish high-entropy (possible key)", 1)
    return None

def scan(path, limit=MAX_SCAN):
    try:
        with open(path, "rb") as f: data = f.read(limit)
    except Exception:
        return []
    return (m.group(0).decode("ascii") for m in PRINTABLE.finditer(data))

CRYPTO = ["AesManaged", "RijndaelManaged", "CryptoStream", "Rfc2898DeriveBytes", "CreateDecryptor",
          "FromBase64String", "SetAssetBundleDecryptKey", "PasswordDeriveBytes", "TripleDES"]

def looks_encrypted(sample):
    # high, uniform entropy over the header region ⇒ the metadata itself is encrypted (keys not plaintext).
    return shannon(sample.decode("latin1")) > 7.4 if sample else False

def main():
    game_dir, data_dir = sys.argv[1], sys.argv[2]
    print("PROGRESS 0 3", flush=True)
    ga = next((os.path.abspath(p) for p in (os.path.join(game_dir, "GameAssembly.dll"), os.path.join(data_dir, "..", "GameAssembly.dll")) if os.path.isfile(p)), None)
    meta = next((os.path.abspath(p) for p in
                 glob.glob(os.path.join(glob.escape(data_dir), "il2cpp_data", "Metadata", "global-metadata.dat")) +
                 glob.glob(os.path.join(glob.escape(data_dir), "**", "global-metadata.dat"), recursive=True) if os.path.isfile(p)), None)   # escaped: `Game [GOG]` (inventory 19 #1)
    if not ga and not meta:
        emit_result({"error": "not an IL2CPP game (GameAssembly.dll / global-metadata.dat not found)"}); return

    obfuscated = encrypted = False
    if meta:
        try:
            with open(meta, "rb") as f: head = f.read(4096)
            obfuscated = head[:4] != META_MAGIC
            encrypted = obfuscated and looks_encrypted(head)
        except Exception: pass
    print("PROGRESS 1 3", flush=True)

    seen = set(); named = []; total = 0; hints = set()
    hex_vals = collections.defaultdict(list)   # length -> [values] (capped)
    for src in (meta, ga):
        if not src: continue
        for s in scan(src):
            total += 1
            if s in seen: continue
            seen.add(s)
            for kw in CRYPTO:
                if kw in s: hints.add(kw)
            if HEX.fullmatch(s):
                if len(hex_vals[len(s)]) < 200: hex_vals[len(s)].append(s)
                continue
            c = classify_named(s)
            if c: named.append({"value": s, "why": c[0], "_r": c[1]})
        print("PROGRESS 2 3", flush=True)

    named.sort(key=lambda x: x["_r"])
    for x in named: x.pop("_r", None)
    # Hex: a length with only a few strings is plausibly a KEY (list it); many ⇒ hashes/GUIDs (count only).
    hex_summary = {}; hex_cands = []
    for ln, vals in sorted(hex_vals.items()):
        hex_summary[ln] = len(vals)
        if len(vals) <= HEX_RARE:
            label = {16: "16-hex (8-byte)", 32: "32-hex (16-byte key / AES-128 / UnityCN)", 64: "64-hex (32-byte key / AES-256)"}[ln]
            for v in vals: hex_cands.append({"value": v, "why": label + " — rare, possible key"})
    candidates = (hex_cands + named)[:80]
    print("PROGRESS 3 3", flush=True)
    emit_result({
        "candidates": candidates, "candidateCount": len(hex_cands) + len(named),
        "cryptoHints": sorted(hints), "hexSummary": hex_summary,
        "strings": total, "obfuscated": obfuscated, "encrypted": encrypted,
        "note": ("Metadata looks ENCRYPTED — keys aren't plaintext; use runtime capture or a memory dump."
                 if encrypted else "cryptoHints show the game uses AES/crypto → look near those classes (dnSpy/Ghidra). "
                 "Bulk hex is content hashes; a rare 32/64-hex or a keyword-named string is the likely key.")
    })

if __name__ == "__main__":
    main()
