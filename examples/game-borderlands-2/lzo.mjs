// LZO1X decompression — what Borderlands 2 (Unreal Engine 3 on PC) compresses its .upk packages with. Read-only: the
// plugin never compresses.
//
// A port to JavaScript of lzo1x_decompress_safe from miniLZO (the "safe" LZO1X decoder, as a state machine instead of
// its gotos), part of the LZO real-time data compression library — http://www.oberhumer.com/opensource/lzo/
//   Copyright (C) 1996-2017 Markus Franz Xaver Johannes Oberhumer. All Rights Reserved.
//   miniLZO is free software (GPL-2.0-or-later): you can redistribute it and/or modify it under the terms of the GNU
//   General Public License as published by the Free Software Foundation, either version 2 of the License, or (at your
//   option) any later version.
// This port is part of LocaForge and, like it, is distributed under the GNU General Public License, version 3 or (at your
// option) any later version — see LICENSE at the root of the repository. It comes with NO WARRANTY.
// SPDX-License-Identifier: GPL-3.0-or-later

/** Decompress `src` (a Buffer / Uint8Array) into exactly `outLen` bytes. Throws on input that runs out or overruns. */
export function lzo1xDecompress(src, outLen) {
  const out = Buffer.allocUnsafe(outLen);
  let ip = 0, op = 0, t = 0, mPos = 0, state;
  const lit = (n) => { if (ip + n > src.length || op + n > outLen) throw new Error("lzo: input or output overrun"); src.copy ? src.copy(out, op, ip, ip + n) : out.set(src.subarray(ip, ip + n), op); ip += n; op += n; };
  const back = (n) => {                                           // copy n bytes from earlier output (they may overlap)
    if (mPos < 0 || op + n > outLen) throw new Error("lzo: a match points outside the output");
    for (let i = 0; i < n; i++) out[op++] = out[mPos++];
  };
  const ext = (base) => { let v = 0; while (src[ip] === 0) { v += 255; ip++; if (ip >= src.length) throw new Error("lzo: input overrun"); } return v + base + src[ip++]; };

  if (src[0] > 17) {
    t = src[ip++] - 17;
    if (t < 4) state = "next"; else { lit(t); state = "first"; }
  } else state = "loop";

  for (;;) {
    if (state === "loop") {                                       // a literal run
      t = src[ip++];
      if (t >= 16) { state = "match"; continue; }
      if (t === 0) t = ext(15);
      lit(t + 3);
      state = "first";
    } else if (state === "first") {                               // right after a literal run: a short match
      t = src[ip++];
      if (t >= 16) { state = "match"; continue; }
      mPos = op - (1 + 0x0800) - (t >> 2) - (src[ip++] << 2);
      back(3);
      state = "done";
    } else if (state === "match") {
      if (t >= 64) {                                              // M2
        mPos = op - 1 - ((t >> 2) & 7) - (src[ip++] << 3);
        t = (t >> 5) - 1;
      } else if (t >= 32) {                                       // M3
        t &= 31;
        if (t === 0) t = ext(31);
        mPos = op - 1 - ((src[ip] >> 2) + (src[ip + 1] << 6));
        ip += 2;
      } else if (t >= 16) {                                       // M4 (or the end)
        mPos = op - ((t & 8) << 11);
        t &= 7;
        if (t === 0) t = ext(7);
        mPos -= (src[ip] >> 2) + (src[ip + 1] << 6);
        ip += 2;
        if (mPos === op) {
          if (op !== outLen) throw new Error(`lzo: ended at ${op} of ${outLen} bytes`);
          return out;
        }
        mPos -= 0x4000;
      } else {                                                    // M1
        mPos = op - 1 - (t >> 2) - (src[ip++] << 2);
        back(2);
        state = "done";
        continue;
      }
      back(t + 2);
      state = "done";
    } else if (state === "done") {
      t = src[ip - 2] & 3;                                        // the literals after a match, in its last byte
      state = t === 0 ? "loop" : "next";
    } else {                                                      // "next": 1–3 literals, then a match
      lit(t);
      t = src[ip++];
      state = "match";
    }
  }
}
