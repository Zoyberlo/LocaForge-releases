// Oodle decompression helper — loads an oo2core DLL the user already has locally (we do NOT redistribute
// Oodle; it's proprietary) and calls OodleLZ_Decompress. UE stores pak/IoStore data as 64KB Oodle blocks;
// this decompresses one already-AES-decrypted compressed buffer into its known raw size.
// Usage:  oodle.exe --check <dll>                         → verify the DLL loads + exports the function
//         oodle.exe <dll> <inFile> <outFile> <rawSize>    → decompress inFile → outFile (rawSize bytes)
using System;
using System.IO;
using System.Runtime.InteropServices;

static class OodleTool {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibrary(string path);   // LoadLibraryW: a game's path may hold letters outside the PC's ANSI code page (inventory 8)
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr h, string name);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate long OodleLZ_Decompress(byte[] src, long srcLen, byte[] dst, long dstLen,
        int fuzzSafe, int checkCRC, int verbosity, IntPtr decBufBase, long decBufSize,
        IntPtr cb, IntPtr cbCtx, IntPtr scratch, long scratchSize, int threadPhase);

    static IntPtr Load(string dll) {
        IntPtr h = LoadLibrary(dll);
        if (h == IntPtr.Zero) { Console.Error.WriteLine("LoadLibrary failed (" + Marshal.GetLastWin32Error() + "): " + dll); return IntPtr.Zero; }
        return h;
    }
    static OodleLZ_Decompress GetDecompress(IntPtr h) {
        IntPtr fn = GetProcAddress(h, "OodleLZ_Decompress");
        if (fn == IntPtr.Zero) { Console.Error.WriteLine("OodleLZ_Decompress not exported"); return null; }
        return (OodleLZ_Decompress)Marshal.GetDelegateForFunctionPointer(fn, typeof(OodleLZ_Decompress));
    }

    static int Main(string[] args) {
        if (args.Length >= 2 && args[0] == "--check") {
            IntPtr h = Load(args[1]); if (h == IntPtr.Zero) return 2;
            var dec = GetDecompress(h); if (dec == null) return 3;
            Console.WriteLine("OK");
            return 0;
        }
        // Batch: decompress many blocks in one process. inFile = all decrypted-compressed blocks concatenated;
        // manifest lines "compOffset,compLen,rawLen"; outFile = concatenated raw output.
        if (args.Length >= 5 && args[0] == "--batch") {
            IntPtr h = Load(args[1]); if (h == IntPtr.Zero) return 2;
            var dec = GetDecompress(h); if (dec == null) return 3;
            byte[] all = File.ReadAllBytes(args[2]);
            string[] lines = File.ReadAllLines(args[3]);
            using (var outS = new FileStream(args[4], FileMode.Create, FileAccess.Write)) {
                foreach (var line in lines) {
                    if (line.Length == 0) continue;
                    var t = line.Split(','); long o = long.Parse(t[0]); int cl = int.Parse(t[1]); long rl = long.Parse(t[2]);
                    byte[] bsrc = new byte[cl]; Array.Copy(all, o, bsrc, 0, cl);
                    byte[] bdst = new byte[rl];
                    long br = dec(bsrc, cl, bdst, rl, 1, 0, 0, IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, 3);
                    if (br != rl) br = dec(bsrc, cl, bdst, rl, 0, 0, 0, IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, 3);
                    if (br != rl) { Console.Error.WriteLine("block decompress returned " + br + ", expected " + rl); return 4; }
                    outS.Write(bdst, 0, (int)rl);
                }
            }
            Console.WriteLine("OK");
            return 0;
        }
        if (args.Length < 4) { Console.Error.WriteLine("usage: oodle <dll> <inFile> <outFile> <rawSize> | --check <dll>"); return 1; }
        string dll = args[0], inF = args[1], outF = args[2]; long rawSize = long.Parse(args[3]);
        IntPtr hh = Load(dll); if (hh == IntPtr.Zero) return 2;
        var d = GetDecompress(hh); if (d == null) return 3;
        byte[] src = File.ReadAllBytes(inF);
        byte[] dst = new byte[rawSize];
        long r = d(src, src.Length, dst, rawSize, 1, 0, 0, IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, 3);
        if (r != rawSize) {   // retry without fuzz-safe (older data)
            r = d(src, src.Length, dst, rawSize, 0, 0, 0, IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, 3);
        }
        if (r != rawSize) { Console.Error.WriteLine("decompress returned " + r + ", expected " + rawSize); return 4; }
        File.WriteAllBytes(outF, dst);
        Console.WriteLine(r);
        return 0;
    }
}
