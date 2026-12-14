// smaz decompression — the fixed-codebook short-string compressor Godot's OptimizedTranslation uses for its
// message payload (thirdparty/misc/smaz.c). We only need DECOMPRESS (to read the source strings); when we
// re-encode a translation we store strings uncompressed (comp_size == uncomp_size), which Godot loads fine —
// so no smaz *compressor* is needed here. Codebook + algorithm are BSD-licensed (Salvatore Sanfilippo, 2006).
//
// Reverse codebook: 254 entries generated verbatim from Godot's smaz.c `Smaz_rcb` (indices 0..253). A byte
// 254 = one verbatim byte follows; 255 = a run of (next+1) verbatim bytes; else = codebook[byte].
const RCB = [" ","the","e","t","a","of","o","and","i","n","s","e ","r"," th"," t","in","he","th","h","he ","to","\r\n","l","s ","d"," a","an","er","c"," o","d ","on"," of","re","of ","t ",", ","is","u","at","   ","n ","or","which","f","m","as","it","that","\n","was","en","  "," w","es"," an"," i","\r","f ","g","p","nd"," s","nd ","ed ","w","ed","http://","for","te","ing","y ","The"," c","ti","r ","his","st"," in","ar","nt",","," to","y","ng"," h","with","le","al","to ","b","ou","be","were"," b","se","o ","ent","ha","ng ","their","\"","hi","from"," f","in ","de","ion","me","v",".","ve","all","re ","ri","ro","is ","co","f t","are","ea",". ","her"," m","er "," p","es ","by","they","di","ra","ic","not","s, ","d t","at ","ce","la","h ","ne","as ","tio","on ","n t","io","we"," a ","om",", a","s o","ur","li","ll","ch","had","this","e t","g ","e\r\n"," wh","ere"," co","e o","a ","us"," d","ss","\n\r\n","\r\n\r","=\""," be"," e","s a","ma","one","t t","or ","but","el","so","l ","e s","s,","no","ter"," wa","iv","ho","e a"," r","hat","s t","ns","ch ","wh","tr","ut","/","have","ly ","ta"," ha"," on","tha","-"," l","ati","en ","pe"," re","there","ass","si"," fo","wa","ec","our","who","its","z","fo","rs",">","ot","un","<","im","th ","nc","ate","><","ver","ad"," we","ly","ee"," n","id"," cl","ac","il","</","rt"," wi","div","e, "," it","whi"," ma","ge","x","e c","men",".com"];
// Precompute each codebook entry as a byte array (Latin-1 — the codebook is ASCII/control bytes).
const RCB_BYTES = RCB.map((s) => Buffer.from(s, "latin1"));

/**
 * Decompress a smaz byte buffer into a UTF-8 Buffer. `expected` (uncomp_size) sizes the output; we stop once
 * it's reached (Godot allocates uncomp_size+1 and trusts the stream). Mirrors smaz_decompress in smaz.c.
 */
export function smazDecompress(buf, expected) {
  const out = Buffer.alloc(expected + 8);        // small slack; we clamp to `expected` on return
  let o = 0;
  let i = 0;
  const n = buf.length;
  while (i < n && o < expected) {
    const c = buf[i];
    if (c === 254) {                               // one verbatim byte
      out[o++] = buf[i + 1]; i += 2;
    } else if (c === 255) {                        // run of (len) verbatim bytes, len = next+1
      const len = buf[i + 1] + 1;
      buf.copy(out, o, i + 2, i + 2 + len); o += len; i += 2 + len;
    } else {                                       // codebook entry
      const b = RCB_BYTES[c];
      b.copy(out, o); o += b.length; i += 1;
    }
  }
  return out.subarray(0, Math.min(o, expected));
}
