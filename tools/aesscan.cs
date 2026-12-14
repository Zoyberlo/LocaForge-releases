// aesscan — scans a running process's memory for AES-256 keys (the expanded key schedule), for
// recovering an Unreal game's pak/IoStore AES key at runtime. Compiled with the built-in .NET csc
// (no downloads). Usage:  aesscan.exe <pid>   → prints found keys (0x...), one per line.
//                          aesscan.exe --selftest → validates the scanner against a planted key.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

static class AesScan {
    // ---- AES-256 key schedule (same algorithm we validated in Node against FIPS-197) ----
    static readonly byte[] S = BuildSbox();
    static readonly byte[] IS = BuildInvSbox();
    static readonly byte[] RCON = { 0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40 };
    static byte[] BuildInvSbox() { byte[] inv = new byte[256]; for (int i = 0; i < 256; i++) inv[S[i]] = (byte)i; return inv; }
    static readonly byte[] M9 = MulTable(9), M11 = MulTable(11), M13 = MulTable(13), M14 = MulTable(14);
    static byte[] MulTable(int m) { byte[] t = new byte[256]; for (int i = 0; i < 256; i++) t[i] = GMul(i, m); return t; }

    static byte[] BuildSbox() {
        byte[] sbox = new byte[256]; byte[] exp = new byte[256]; byte[] log = new byte[256];
        int x = 1;
        for (int i = 0; i < 255; i++) { exp[i] = (byte)x; log[x] = (byte)i; x ^= (x << 1) ^ ((x & 0x80) != 0 ? 0x11b : 0); x &= 0xff; }
        Func<int, int> inv = a => a == 0 ? 0 : exp[(255 - log[a]) % 255];
        for (int i = 0; i < 256; i++) { int s = inv(i), y = s; for (int c = 0; c < 4; c++) { y = ((y << 1) | (y >> 7)) & 0xff; s ^= y; } sbox[i] = (byte)(s ^ 0x63); }
        return sbox;
    }

    static byte[] Expand256(byte[] key, int off) { byte[] w = new byte[240]; Expand256Into(key, off, w); return w; }
    static void Expand256Into(byte[] key, int off, byte[] w) {
        Array.Copy(key, off, w, 0, 32);
        for (int i = 8; i < 60; i++) {
            int p = (i - 1) * 4; int t0 = w[p], t1 = w[p + 1], t2 = w[p + 2], t3 = w[p + 3];
            if (i % 8 == 0) { int r = t0; t0 = S[t1] ^ RCON[i / 8]; t1 = S[t2]; t2 = S[t3]; t3 = S[r]; }
            else if (i % 8 == 4) { t0 = S[t0]; t1 = S[t1]; t2 = S[t2]; t3 = S[t3]; }
            int q = (i - 8) * 4, o = i * 4;
            w[o] = (byte)(w[q] ^ t0); w[o + 1] = (byte)(w[q + 1] ^ t1); w[o + 2] = (byte)(w[q + 2] ^ t2); w[o + 3] = (byte)(w[q + 3] ^ t3);
        }
    }

    // Scan a buffer [0,len) for AES-256 schedules; add found keys (hex) to `found`.
    static void ScanBuffer(byte[] buf, int len, HashSet<string> found) {
        int end = len - 240;
        for (int off = 0; off <= end; off += 4) {
            // cheap pre-check: first expanded word (bytes off+32..35) must match
            int p = off + 28; int t0 = buf[p], t1 = buf[p + 1], t2 = buf[p + 2], t3 = buf[p + 3];
            if (buf[off + 32] != (byte)(buf[off] ^ (S[t1] ^ RCON[1]))) continue;
            if (buf[off + 33] != (byte)(buf[off + 1] ^ S[t2])) continue;
            if (buf[off + 34] != (byte)(buf[off + 2] ^ S[t3])) continue;
            if (buf[off + 35] != (byte)(buf[off + 3] ^ S[t0])) continue;
            byte[] sched = Expand256(buf, off); bool ok = true;
            for (int j = 0; j < 240; j++) if (sched[j] != buf[off + j]) { ok = false; break; }
            if (ok) { var sb = new System.Text.StringBuilder("0x"); for (int j = 0; j < 32; j++) sb.Append(buf[off + j].ToString("X2")); found.Add(sb.ToString()); }
        }
    }

    // ---- AES-256 single-block decrypt (inverse cipher), for validation-based key recovery ----
    static byte GMul(int a, int b) { int p = 0; for (int i = 0; i < 8; i++) { if ((b & 1) != 0) p ^= a; bool hi = (a & 0x80) != 0; a = (a << 1) & 0xff; if (hi) a ^= 0x1b; b >>= 1; } return (byte)p; }
    static void AddRoundKey(byte[] s, byte[] rk, int round) { int b = round * 16; for (int c = 0; c < 4; c++) for (int r = 0; r < 4; r++) s[r + 4 * c] ^= rk[b + c * 4 + r]; }
    static void InvSubBytes(byte[] s) { for (int i = 0; i < 16; i++) s[i] = IS[s[i]]; }
    static void InvShiftRows(byte[] s) {
        byte t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;         // row1 >> 1
        t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;     // row2 >> 2
        t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;            // row3 >> 3
    }
    static void InvMixColumns(byte[] s) {
        for (int c = 0; c < 4; c++) { int i = 4 * c; byte a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
            s[i]     = (byte)(M14[a0] ^ M11[a1] ^ M13[a2] ^ M9[a3]);
            s[i + 1] = (byte)(M9[a0] ^ M14[a1] ^ M11[a2] ^ M13[a3]);
            s[i + 2] = (byte)(M13[a0] ^ M9[a1] ^ M14[a2] ^ M11[a3]);
            s[i + 3] = (byte)(M11[a0] ^ M13[a1] ^ M9[a2] ^ M14[a3]);
        }
    }
    static void DecryptBlock(byte[] rk, byte[] ct, int ctOff, byte[] pt, int ptOff) { DecryptBlock(rk, ct, ctOff, pt, ptOff, new byte[16]); }
    static void DecryptBlock(byte[] rk, byte[] ct, int ctOff, byte[] pt, int ptOff, byte[] s) {
        for (int i = 0; i < 16; i++) s[i] = ct[ctOff + i];
        AddRoundKey(s, rk, 14);
        for (int round = 13; round >= 1; round--) { InvShiftRows(s); InvSubBytes(s); AddRoundKey(s, rk, round); InvMixColumns(s); }
        InvShiftRows(s); InvSubBytes(s); AddRoundKey(s, rk, 0);
        for (int i = 0; i < 16; i++) pt[ptOff + i] = s[i];
    }

    // Validation scan: for each high-entropy 32-byte window, decrypt the pak index ciphertext and check
    // the result is self-consistent — the FString length field matches a null-terminated printable path
    // (the mount point). Mount-independent (no "../" assumption). A wrong key's length field lands in the
    // valid 2..44 range only ~1 in 10^8, so almost every survivor rejects after a single block decrypt.
    static bool SelfConsistent(byte[] pt, int decrypted) {
        int L = pt[0] | (pt[1] << 8) | (pt[2] << 16) | (pt[3] << 24);
        if (L < 2 || L > 44 || 4 + L > decrypted) return false;
        if (pt[4 + L - 1] != 0) return false;                       // null terminator exactly at the stated length
        bool slash = false;
        for (int i = 4; i < 3 + L; i++) { byte c = pt[i]; if (c < 0x20 || c > 0x7e) return false; if (c == 0x2f || c == 0x5c) slash = true; }
        return slash;
    }
    static void ScanBufferValidate(byte[] buf, int len, byte[] ct, HashSet<string> found) {
        if (len < 32) return;
        int hi = 0, zeros = 0;
        for (int i = 0; i < 32; i++) { byte b = buf[i]; if ((b & 0x80) != 0) hi++; if (b == 0) zeros++; }
        byte[] pt = new byte[48], rk = new byte[240], s16 = new byte[16]; int last = len - 32;
        int dec = ct.Length >= 48 ? 48 : (ct.Length >= 32 ? 32 : 16); int mask = gAlign - 1;
        for (int off = 0; ; off++) {
            if ((off & mask) == 0 && hi >= 8 && hi <= 24 && zeros <= 3) {
                Expand256Into(buf, off, rk);
                DecryptBlock(rk, ct, 0, pt, 0, s16);
                int L = pt[0] | (pt[1] << 8) | (pt[2] << 16) | (pt[3] << 24);
                if (L >= 2 && L <= 44) {
                    int need = 4 + L;
                    if (need > 16 && ct.Length >= 32) { DecryptBlock(rk, ct, 16, pt, 16, s16); if (need > 32 && ct.Length >= 48) DecryptBlock(rk, ct, 32, pt, 32, s16); }
                    if (SelfConsistent(pt, dec)) { var sb = new System.Text.StringBuilder("0x"); for (int j = 0; j < 32; j++) sb.Append(buf[off + j].ToString("X2")); found.Add(sb.ToString()); }
                }
            }
            if (off >= last) break;
            byte o = buf[off], n = buf[off + 32];
            if ((o & 0x80) != 0) hi--; if ((n & 0x80) != 0) hi++;
            if (o == 0) zeros--; if (n == 0) zeros++;
        }
    }

    // ---- process memory access ----
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("ntdll.dll")] static extern uint NtSuspendProcess(IntPtr h);   // freeze the target so its memory is a stable snapshot during the scan
    [DllImport("ntdll.dll")] static extern uint NtResumeProcess(IntPtr h);    // ...and thaw it after: findkey retries while the game loads its key
    static bool gSuspend = false;
    [DllImport("kernel32.dll")] static extern IntPtr VirtualQueryEx(IntPtr h, IntPtr addr, out MBI mbi, IntPtr len);
    [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr baseAddr, byte[] buf, IntPtr size, out IntPtr read);

    [StructLayout(LayoutKind.Sequential)]
    struct MBI { public IntPtr BaseAddress, AllocationBase; public uint AllocationProtect; public IntPtr RegionSize; public uint State, Protect, Type; }
    const uint MEM_COMMIT = 0x1000, PAGE_GUARD = 0x100, PAGE_NOACCESS = 0x01, MEM_PRIVATE = 0x20000;
    const uint READABLE = 0x02 | 0x04 | 0x08 | 0x20 | 0x40 | 0x80;   // R, RW, WC, XR, XRW, XWC
    const int CHUNK = 64 * 1024 * 1024;
    static int gAlign = 1;   // only test offsets that are multiples of this (the heap-resident key is ≥8-aligned)

    // Dump all committed, readable regions of a process to a file (raw concatenation) for offline analysis.
    static int Dump(int pid, string outPath) {
        IntPtr h = OpenProcess(0x10 | 0x400, false, pid);
        if (h == IntPtr.Zero) { Console.Error.WriteLine("could not open process " + pid); return 3; }
        var fsOut = new System.IO.FileStream(outPath, System.IO.FileMode.Create, System.IO.FileAccess.Write);
        byte[] buf = new byte[CHUNK]; long total = 0; int regions = 0;
        IntPtr addr = IntPtr.Zero; int mbiSize = Marshal.SizeOf(typeof(MBI)); MBI mbi; IntPtr read;
        while (VirtualQueryEx(h, addr, out mbi, (IntPtr)mbiSize) != IntPtr.Zero) {
            long size = (long)mbi.RegionSize, baseA = (long)mbi.BaseAddress;
            if (mbi.State == MEM_COMMIT && (mbi.Protect & PAGE_GUARD) == 0 && (mbi.Protect & READABLE) != 0) {
                long rem = size, pos = baseA; regions++;
                while (rem > 0) { int want = (int)Math.Min(rem, (long)buf.Length); if (ReadProcessMemory(h, (IntPtr)pos, buf, (IntPtr)want, out read) && (long)read > 0) { fsOut.Write(buf, 0, (int)read); total += (long)read; } pos += want; rem -= want; }
            }
            long next = baseA + size; if (next <= (long)addr) break; addr = (IntPtr)next;
        }
        fsOut.Close(); CloseHandle(h);
        Console.Error.WriteLine("dumped " + total + " bytes from " + regions + " regions");
        Console.WriteLine(total);
        return 0;
    }

    static int Scan(int pid, HashSet<string> found, byte[] ct) {
        IntPtr h = OpenProcess(0x10 | 0x400 | 0x800, false, pid);   // VM_READ | QUERY_INFORMATION | SUSPEND_RESUME
        if (h == IntPtr.Zero) return -1;
        if (gSuspend) NtSuspendProcess(h);   // stable snapshot: memory stops changing + game stops competing for CPU
        try {
        IntPtr addr = IntPtr.Zero; int mbiSize = Marshal.SizeOf(typeof(MBI)); int regions = 0; long totalBytes = 0;
        MBI mbi; IntPtr read;
        while (VirtualQueryEx(h, addr, out mbi, (IntPtr)mbiSize) != IntPtr.Zero) {
            long size = (long)mbi.RegionSize; long baseA = (long)mbi.BaseAddress;
            if (mbi.State == MEM_COMMIT && (mbi.Protect & PAGE_GUARD) == 0 && (mbi.Protect & READABLE) != 0) {
                long remaining = size, pos = baseA;
                while (remaining > 0) {
                    int want = (int)Math.Min(remaining, (long)CHUNK);
                    byte[] buf = new byte[want];
                    if (ReadProcessMemory(h, (IntPtr)pos, buf, (IntPtr)want, out read) && (long)read >= 240) { if (ct != null) ScanBufferValidate(buf, (int)read, ct, found); else ScanBuffer(buf, (int)read, found); regions++; totalBytes += (long)read; }
                    long adv = want - 240 > 0 ? want - 240 : want;   // 240-byte overlap so a key spanning a chunk boundary is caught
                    pos += adv; remaining -= adv;
                }
            }
            long next = baseA + size; if (next <= (long)addr) break; addr = (IntPtr)next;
        }
        Console.Error.WriteLine("scanned " + totalBytes + " bytes / " + regions + " regions");
        return regions;
        } finally {
            if (gSuspend) NtResumeProcess(h);   // never leave the game frozen: the next retry must see it run on (inventory 8 #1)
            CloseHandle(h);
        }
    }

    static byte[] HexToBytes(string h) { if (h.StartsWith("0x") || h.StartsWith("0X")) h = h.Substring(2); byte[] b = new byte[h.Length / 2]; for (int i = 0; i < b.Length; i++) b[i] = Convert.ToByte(h.Substring(i * 2, 2), 16); return b; }

    static void ScanFile(string path, byte[] ct, HashSet<string> found) {   // stream in chunks → handles multi-GB dumps
        using (var fs = new System.IO.FileStream(path, System.IO.FileMode.Open, System.IO.FileAccess.Read)) {
            int CH = 256 * 1024 * 1024; byte[] buf = new byte[CH + 256]; int carry = 0;
            while (true) {
                int got = fs.Read(buf, carry, CH); int total = carry + got;
                if (total >= 32) ScanBufferValidate(buf, total, ct, found);
                if (got == 0) break;
                carry = System.Math.Min(256, total); System.Array.Copy(buf, total - carry, buf, 0, carry);
            }
        }
    }

    // Diagnostic: for each entropy survivor, decrypt block 0 and keep candidates whose first field looks
    // like an FString length (bytes 1,2,3 zero, byte 0 in 1..200) — mount-independent. Prints key + the
    // first 48 decrypted bytes so the real mount format is revealed. Streams the file in chunks (handles
    // multi-GB memory dumps that don't fit a single array).
    static void DiagBuffer(byte[] buf, int len, byte[] ct, System.Collections.Generic.List<string> outp) {
        if (len < 32) return;
        int hi = 0, zeros = 0; for (int i = 0; i < 32; i++) { byte b = buf[i]; if ((b & 0x80) != 0) hi++; if (b == 0) zeros++; }
        byte[] pt = new byte[48], rk = new byte[240], s16 = new byte[16]; int last = len - 32;
        for (int off = 0; ; off++) {
            if (hi >= 8 && hi <= 24 && zeros <= 3) {
                Expand256Into(buf, off, rk);
                DecryptBlock(rk, ct, 0, pt, 0, s16);
                if (pt[1] == 0 && pt[2] == 0 && pt[3] == 0 && pt[0] >= 1 && pt[0] <= 200) {
                    if (ct.Length >= 32) { DecryptBlock(rk, ct, 16, pt, 16, s16); if (ct.Length >= 48) DecryptBlock(rk, ct, 32, pt, 32, s16); }
                    var sb = new System.Text.StringBuilder(); for (int j = 0; j < 32; j++) sb.Append(buf[off + j].ToString("X2")); sb.Append(' ');
                    for (int j = 0; j < 48; j++) sb.Append(pt[j].ToString("X2"));
                    outp.Add(sb.ToString());
                }
            }
            if (off >= last) break;
            byte o = buf[off], n = buf[off + 32];
            if ((o & 0x80) != 0) hi--; if ((n & 0x80) != 0) hi++;
            if (o == 0) zeros--; if (n == 0) zeros++;
        }
    }
    static void ScanFileStream(string path, byte[] ct, System.Collections.Generic.List<string> outp) {
        using (var fs = new System.IO.FileStream(path, System.IO.FileMode.Open, System.IO.FileAccess.Read)) {
            int CH = 256 * 1024 * 1024; byte[] buf = new byte[CH + 256]; int carry = 0;
            while (true) {
                int got = fs.Read(buf, carry, CH); int total = carry + got;
                if (total >= 32) DiagBuffer(buf, total, ct, outp);
                if (got == 0) break;
                carry = Math.Min(256, total); Array.Copy(buf, total - carry, buf, 0, carry);
            }
        }
    }

    static int Main(string[] args) {
        var found = new HashSet<string>();
        if (args.Length == 0) { Console.Error.WriteLine("usage: aesscan <pid> [--index <hex32>] | --selftest | --selftest-decrypt"); return 2; }
        if (args[0] == "--selftest") {
            byte[] key = new byte[32]; for (int i = 0; i < 32; i++) key[i] = (byte)(i * 7 + 1);
            byte[] sched = Expand256(key, 0);
            byte[] buf = new byte[400]; Array.Copy(sched, 0, buf, 40, 240);
            ScanBuffer(buf, 400, found);
            Console.WriteLine(found.Count == 1 ? "SELFTEST OK " + new List<string>(found)[0] : "SELFTEST FAIL");
            return found.Count == 1 ? 0 : 1;
        }
        if (args[0] == "--selftest-decrypt") {   // FIPS-197 AES-256 ECB known-answer test
            byte[] key = HexToBytes("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
            byte[] ct = HexToBytes("8ea2b7ca516745bfeafc49904b496089");
            byte[] pt = new byte[16]; DecryptBlock(Expand256(key, 0), ct, 0, pt, 0);
            string got = BitConverter.ToString(pt).Replace("-", "").ToLower();
            bool ok = got == "00112233445566778899aabbccddeeff";
            Console.WriteLine((ok ? "DECRYPT OK " : "DECRYPT FAIL ") + got);
            return ok ? 0 : 1;
        }
        if (args[0] == "--dump") { return Dump(int.Parse(args[1]), args[2]); }
        byte[] index = null;
        for (int i = 1; i < args.Length; i++) { if (i < args.Length - 1 && args[i] == "--index") index = HexToBytes(args[i + 1]); if (i < args.Length - 1 && args[i] == "--align") gAlign = int.Parse(args[i + 1]); if (args[i] == "--suspend") gSuspend = true; }
        if (args[0] == "--diagfile") {
            if (index == null) { Console.Error.WriteLine("--diagfile needs --index <hex>"); return 2; }
            var outp = new System.Collections.Generic.List<string>();
            ScanFileStream(args[1], index, outp);
            foreach (var line in outp) Console.WriteLine(line);
            Console.Error.WriteLine("candidates: " + outp.Count);
            return 0;
        }
        if (args[0] == "--scanfile") {
            if (index == null) { Console.Error.WriteLine("--scanfile needs --index <hex32>"); return 2; }
            ScanFile(args[1], index, found);
            foreach (var k in found) Console.WriteLine(k);
            return 0;
        }
        int pid = int.Parse(args[0]);
        int r = Scan(pid, found, index);
        if (r < 0) { Console.Error.WriteLine("could not open process " + pid); return 3; }
        foreach (var k in found) Console.WriteLine(k);
        return 0;
    }
}
