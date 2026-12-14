// LocaForge folder picker (/api/pick-folder on Windows): the modern Explorer-style "Select folder" dialog
// (IFileOpenDialog + FOS_PICKFOLDERS) — Windows PowerShell's WinForms FolderBrowserDialog is the old tree box.
// Owned by the LocaForge window (so it opens centered on it, modal), else by a hidden topmost helper window.
// Built on first use by src/server/routes.mjs with the .NET Framework csc, like aesscan.cs (tools/*.exe is ignored).
// Usage: pickfolder.exe [title] [defaultFolder]  ->  the chosen folder on stdout (UTF-8); nothing + exit 1 when cancelled.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

static class PickFolder
{
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    class FileOpenDialogCoClass { }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler();
        void GetParent();
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes();
        void Compare();
    }

    // IModalWindow::Show, then IFileDialog in vtable order; methods never called keep their slot with no parameters.
    [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileOpenDialog
    {
        [PreserveSig] int Show(IntPtr hwndOwner);
        void SetFileTypes();
        void SetFileTypeIndex();
        void GetFileTypeIndex();
        void Advise();
        void Unadvise();
        void SetOptions(uint fos);
        void GetOptions(out uint fos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder();
        void GetCurrentSelection();
        void SetFileName();
        void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel();
        void SetFileNameLabel();
        void GetResult(out IShellItem ppsi);
        void AddPlace();
        void SetDefaultExtension();
        void Close();
        void SetClientGuid([In] ref Guid guid);
    }

    const uint FOS_NOCHANGEDIR = 0x8, FOS_PICKFOLDERS = 0x20, FOS_FORCEFILESYSTEM = 0x40, FOS_PATHMUSTEXIST = 0x800;
    const uint SIGDN_FILESYSPATH = 0x80058000;
    // The dialog remembers its last folder per client GUID: LocaForge's own, not shared with other apps.
    static readonly Guid Client = new Guid("6f1c2a9e-4b7d-4c1e-9a35-2d8e0b7f5a41");

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHCreateItemFromParsingName(string pszPath, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem ppv);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr lParam);

    static string Title(IntPtr h)
    {
        var sb = new StringBuilder(256);
        GetWindowText(h, sb, sb.Capacity);
        return sb.ToString();
    }

    // The LocaForge window: the foreground one when it is ours (the user just clicked in it), else any visible one that
    // is not minimized (a dialog owned by a minimized window opens in the screen's corner).
    static IntPtr FindOwner()
    {
        IntPtr fg = GetForegroundWindow();
        if (fg != IntPtr.Zero && !IsIconic(fg) && Title(fg).StartsWith("LocaForge")) return fg;
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) => {
            if (IsWindowVisible(h) && !IsIconic(h) && Title(h) == "LocaForge") { found = h; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    [STAThread]
    static int Main(string[] args)
    {
        string title = args.Length > 0 && args[0].Length > 0 ? args[0] : "Select the game folder";
        string start = args.Length > 1 ? args[1] : "";
        var dlg = (IFileOpenDialog)new FileOpenDialogCoClass();
        Form helper = null;
        try
        {
            uint fos;
            dlg.GetOptions(out fos);
            dlg.SetOptions(fos | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR);
            dlg.SetTitle(title);
            Guid client = Client;
            dlg.SetClientGuid(ref client);
            if (start.Length > 0 && Directory.Exists(start))
            {
                IShellItem item;
                if (SHCreateItemFromParsingName(start, IntPtr.Zero, typeof(IShellItem).GUID, out item) == 0) dlg.SetDefaultFolder(item);
            }
            IntPtr owner = FindOwner();
            if (owner == IntPtr.Zero)
            {   // no LocaForge window found: a never-shown topmost window keeps the dialog in front
                helper = new Form { TopMost = true, ShowInTaskbar = false, StartPosition = FormStartPosition.CenterScreen };
                owner = helper.Handle;
            }
            if (dlg.Show(owner) != 0) return 1;   // cancelled (HRESULT_FROM_WIN32(ERROR_CANCELLED)) or failed
            IShellItem result;
            dlg.GetResult(out result);
            string path;
            result.GetDisplayName(SIGDN_FILESYSPATH, out path);
            byte[] bytes = Encoding.UTF8.GetBytes(path);
            using (Stream o = Console.OpenStandardOutput()) o.Write(bytes, 0, bytes.Length);
            return 0;
        }
        finally
        {
            if (helper != null) helper.Dispose();
            Marshal.ReleaseComObject(dlg);
        }
    }
}
