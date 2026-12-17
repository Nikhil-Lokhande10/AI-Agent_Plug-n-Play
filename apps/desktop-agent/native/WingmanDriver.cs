// Wingman Windows driver (ADR-129). One JSON request per line on stdin, one JSON reply per line on stdout, plus
// {"event":"stop","by":"hotkey|takeover|button"} when the user wants the PC back. It decides nothing: the Node
// agent checks every action first. Built at first run with the C# compiler that ships with Windows (C# 5), so
// there is no native dependency to install.
//
// The approach follows the Windows client of Freefall (MIT, github.com/walidboulanouar/freefall): input tagged in
// dwExtraInfo so our own events are told apart from the user's, low-level hooks for Esc twice and takeover, UI
// Automation to number the controls on screen, and password fields never read. No code was copied.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

static class Native
{
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    public delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct KBD { public uint vk, scan, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] public struct MSL { public POINT pt; public uint data, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION u; }

    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool on);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] i, int size);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern IntPtr SetWindowsHookEx(int id, HookProc f, IntPtr mod, uint thread);
    [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string n);
    [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
}

/// The "Wingman is using your PC" pill: always on top, never takes focus, never appears in a capture.
class Pill : Form
{
    readonly Label text = new Label();
    public Pill()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(17, 74, 61);
        text.ForeColor = Color.White;
        text.AutoSize = true;
        text.Font = new Font("Segoe UI Semibold", 10f);
        text.Padding = new Padding(16, 9, 16, 9);
        Controls.Add(text);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams
    {
        get
        {
            var p = base.CreateParams;
            p.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008; // NOACTIVATE, TOOLWINDOW, TOPMOST
            return p;
        }
    }
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        Native.SetWindowDisplayAffinity(Handle, 0x11); // WDA_EXCLUDEFROMCAPTURE
    }
    public void Say(string s)
    {
        text.Text = s;
        Size = text.PreferredSize;
        var b = Screen.PrimaryScreen.Bounds;
        Location = new Point(b.Left + (b.Width - Width) / 2, b.Top + 14);
        using (var path = new GraphicsPath())
        {
            int d = Height;
            path.AddArc(0, 0, d, d, 90, 180);
            path.AddArc(Width - d, 0, d, d, 270, 180);
            path.CloseFigure();
            Region = new Region(path);
        }
        if (!Visible) Show();
    }
}

static class Driver
{
    static readonly UIntPtr TAG = new UIntPtr(0x57494E47); // marks our own input
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static readonly object OutLock = new object();
    static TextWriter output;
    static Pill pill;
    static volatile string state = "ended";
    static volatile bool armed; // after the first real action; before it, the user is still letting go of the mouse
    static volatile bool halt; // set by a stop: typing and waiting end at once
    static long graceUntil, lastEsc;
    static double travel;
    static long travelFrom;
    static Native.POINT lastPt;
    static double scale = 1;
    static Native.HookProc keyProc, mouseProc; // kept alive for the hooks

    static long Now() { return Stopwatch.GetTimestamp() * 1000 / Stopwatch.Frequency; }

    static void Emit(object o)
    {
        lock (OutLock) { output.WriteLine(Json.Serialize(o)); output.Flush(); }
    }

    /// `what` says which kind of input it was (never which key), so a surprising stop can be explained.
    static void StopBy(string by, string what)
    {
        if (state == "ended") return;
        Console.Error.WriteLine("stopped by the user: " + what);
        state = "ended";
        armed = false;
        halt = true;
        ThreadPool.QueueUserWorkItem(_ => Emit(new Dictionary<string, object> { { "event", "stop" }, { "by", by } }));
        pill.BeginInvoke((Action)(() => pill.Hide()));
    }

    static bool UserCounts() { return state == "working" && armed && Now() > graceUntil; }

    static IntPtr OnKey(int code, IntPtr w, IntPtr l)
    {
        if (code >= 0 && ((int)w == 0x100 || (int)w == 0x104))
        {
            var k = (Native.KBD)Marshal.PtrToStructure(l, typeof(Native.KBD));
            if (k.extra != TAG)
            {
                if (k.vk == 0x1B)
                {
                    if (Now() - lastEsc < 700) StopBy("hotkey", "Esc twice");
                    lastEsc = Now();
                }
                else if (UserCounts()) StopBy("takeover", "key press");
            }
        }
        return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
    }

    static IntPtr OnMouse(int code, IntPtr w, IntPtr l)
    {
        if (code >= 0)
        {
            var m = (Native.MSL)Marshal.PtrToStructure(l, typeof(Native.MSL));
            if (m.extra != TAG)
            {
                int msg = (int)w;
                bool down = msg == 0x201 || msg == 0x204 || msg == 0x207 || msg == 0x20B;
                if (down && pill.Visible && pill.Bounds.Contains(m.pt.X, m.pt.Y)) StopBy("button", "indicator clicked");
                else if ((down || msg == 0x20A || msg == 0x20E) && UserCounts()) StopBy("takeover", down ? "mouse button" : "scroll wheel");
                else if (msg == 0x200)
                {
                    // A nudge is not a takeover; moving the pointer a clear distance within a second is.
                    if (Now() - travelFrom > 1000) { travelFrom = Now(); travel = 0; }
                    else travel += Math.Abs(m.pt.X - lastPt.X) + Math.Abs(m.pt.Y - lastPt.Y);
                    if (travel > 250 && UserCounts()) StopBy("takeover", "mouse moved");
                }
            }
            lastPt = m.pt;
        }
        return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
    }

    // ── windows and apps ──

    /// The process that owns a window; a Store app is named by its own process, not by the frame host that draws it.
    /// A browser window counts only when Wingman opened it. The user's own windows, of any profile, go by another
    /// name that nobody can grant, so they are never shown, read or acted in.
    static readonly Dictionary<string, IntPtr> Ours = new Dictionary<string, IntPtr>(StringComparer.OrdinalIgnoreCase);

    static string ProcessOf(IntPtr h, out uint pid)
    {
        Native.GetWindowThreadProcessId(h, out pid);
        string name = NameOf(pid);
        if (Browsers.Contains(name))
        {
            IntPtr ours;
            return Ours.TryGetValue(name, out ours) && Native.GetAncestor(h, 3) == ours ? name : name + "-of-the-user"; // GA_ROOTOWNER
        }
        if (name != "ApplicationFrameHost") return name;
        uint host = pid, found = 0;
        Native.EnumChildWindows(h, (c, _) =>
        {
            uint p;
            Native.GetWindowThreadProcessId(c, out p);
            if (p != host) { found = p; return false; }
            return true;
        }, IntPtr.Zero);
        if (found == 0) return name;
        pid = found;
        return NameOf(found);
    }

    static string NameOf(uint pid)
    {
        try { using (var p = Process.GetProcessById((int)pid)) return p.ProcessName; }
        catch { return ""; }
    }

    static Rectangle RectOf(IntPtr h)
    {
        Native.RECT r;
        if (Native.DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(Native.RECT))) != 0) Native.GetWindowRect(h, out r);
        return Rectangle.FromLTRB(r.L, r.T, r.R, r.B);
    }

    /// Visible top-level windows, topmost first.
    static List<IntPtr> Windows()
    {
        var list = new List<IntPtr>();
        Native.EnumWindows((h, _) =>
        {
            int cloaked;
            if (Native.IsWindowVisible(h) && !Native.IsIconic(h)
                && !(Native.DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0)
                && h != pill.Handle)
            {
                var r = RectOf(h);
                // A click-through, layered overlay covers the screen without hiding what is under it.
                bool overlay = (Native.GetWindowLong(h, -20) & 0x80020) == 0x80020;
                if (r.Width > 1 && r.Height > 1 && !overlay) list.Add(h);
            }
            return true;
        }, IntPtr.Zero);
        return list;
    }

    static IntPtr FindWindow(string process)
    {
        foreach (var h in Windows())
        {
            uint pid;
            if (string.Equals(ProcessOf(h, out pid), process, StringComparison.OrdinalIgnoreCase) && RectOf(h).Width > 60) return h;
        }
        IntPtr min = IntPtr.Zero;
        Native.EnumWindows((h, _) =>
        {
            uint pid;
            if (Native.IsWindowVisible(h) && Native.IsIconic(h) && string.Equals(ProcessOf(h, out pid), process, StringComparison.OrdinalIgnoreCase)) { min = h; return false; }
            return true;
        }, IntPtr.Zero);
        return min;
    }

    static void Focus(string process)
    {
        IntPtr h = FindWindow(process);
        if (h == IntPtr.Zero) throw new Exception("the app has no open window");
        if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
        for (int i = 0; i < 4 && Native.GetForegroundWindow() != h; i++)
        {
            uint p, me = Native.GetCurrentThreadId(), fg = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out p);
            Native.AttachThreadInput(me, fg, true);
            Native.BringWindowToTop(h);
            Native.SetForegroundWindow(h);
            Native.AttachThreadInput(me, fg, false);
            Thread.Sleep(120);
            if (i == 1 && Native.GetForegroundWindow() != h) { Native.ShowWindow(h, 6); Thread.Sleep(150); Native.ShowWindow(h, 9); Thread.Sleep(250); }
        }
        if (Native.GetForegroundWindow() != h) throw new Exception("Windows did not bring the app to the front");
    }

    static void Open(string file, string process, string arguments)
    {
        IntPtr ours;
        if (Browsers.Contains(process) && !(Ours.TryGetValue(process, out ours) && Native.IsWindow(ours)))
        {
            var before = new HashSet<IntPtr>(Windows());
            Process.Start(new ProcessStartInfo(file, "--new-window " + arguments) { UseShellExecute = true });
            IntPtr fresh = IntPtr.Zero;
            for (int i = 0; i < 100 && fresh == IntPtr.Zero; i++)
            {
                Rest(100);
                fresh = Windows().Find(h =>
                {
                    uint pid;
                    Native.GetWindowThreadProcessId(h, out pid);
                    return !before.Contains(h) && NameOf(pid).Equals(process, StringComparison.OrdinalIgnoreCase) && RectOf(h).Width > 300;
                });
            }
            if (fresh == IntPtr.Zero) throw new Exception("the browser did not open a window");
            Ours[process] = fresh;
            Rest(1500);
        }
        if (FindWindow(process) == IntPtr.Zero)
        {
            Process.Start(new ProcessStartInfo(file) { UseShellExecute = true });
            for (int i = 0; i < 80 && FindWindow(process) == IntPtr.Zero; i++) Rest(100);
            Rest(500);
        }
        Focus(process);
    }

    // ── observing ──

    static readonly Dictionary<int, string> Roles = new Dictionary<int, string> {
        { ControlType.Button.Id, "button" }, { ControlType.SplitButton.Id, "button" }, { ControlType.Edit.Id, "field" },
        { ControlType.Document.Id, "document" }, { ControlType.Hyperlink.Id, "link" }, { ControlType.TabItem.Id, "tab" },
        { ControlType.MenuItem.Id, "menu item" }, { ControlType.ListItem.Id, "row" }, { ControlType.TreeItem.Id, "row" },
        { ControlType.DataItem.Id, "cell" }, { ControlType.CheckBox.Id, "checkbox" }, { ControlType.RadioButton.Id, "radio" },
        { ControlType.ComboBox.Id, "list" }, { ControlType.Slider.Id, "slider" }, { ControlType.Text.Id, "text" },
    };

    static readonly HashSet<string> TitleBar = new HashSet<string> { "Minimize", "Maximize", "Restore", "Close", "SystemMenuBar" };

    class Control1 { public string Role, Name, Value; public Rectangle R; public bool Password; }

    static readonly HashSet<string> Browsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "msedge", "chrome" };
    static string Tidy(string s, int max) { s = System.Text.RegularExpressions.Regex.Replace(s ?? "", @"\s+", " ").Trim(); return s.Length > max ? s.Substring(0, max) : s; }

    /// Controls of every visible window of the process in front (its menus and dialogs are windows of their own).
    static List<Control1> Controls(uint pid, string app)
    {
        var found = new List<Control1>();
        var req = new CacheRequest { TreeScope = TreeScope.Element, AutomationElementMode = AutomationElementMode.None };
        req.Add(AutomationElement.NameProperty);
        req.Add(AutomationElement.ControlTypeProperty);
        req.Add(AutomationElement.BoundingRectangleProperty);
        req.Add(AutomationElement.IsPasswordProperty);
        req.Add(AutomationElement.AutomationIdProperty);
        var kinds = new List<Condition>();
        foreach (int id in Roles.Keys) kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.LookupById(id)));
        var cond = new AndCondition(
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false),
            new PropertyCondition(AutomationElement.IsEnabledProperty, true),
            new OrCondition(kinds.ToArray()));
        foreach (var h in Windows())
        {
            uint p;
            // By name as well: all Chrome windows share one process, and only the one Wingman opened may be read.
            if (ProcessOf(h, out p) != app || p != pid) continue;
            var root = AutomationElement.FromHandle(h); // outside the cache scope, which gives elements no live handle
            var here = new List<Control1>();
            using (req.Activate())
                foreach (AutomationElement e in root.FindAll(TreeScope.Descendants, cond))
                {
                    var r = e.Cached.BoundingRectangle;
                    if (r.IsEmpty || r.Width < 4 || r.Height < 4) continue;
                    // Title-bar buttons are left out: closing a window is the close_app action, which is confirmed.
                    if (r.Top < RectOf(h).Top + 60 && (TitleBar.Contains(e.Cached.AutomationId) || TitleBar.Contains(e.Cached.Name) || e.Cached.Name == "System")) continue;
                    here.Add(new Control1 {
                        Role = e.Cached.IsPassword ? "password" : Roles[e.Cached.ControlType.Id],
                        Name = e.Cached.Name ?? "", Password = e.Cached.IsPassword,
                        R = Rectangle.FromLTRB((int)r.Left, (int)r.Top, (int)r.Right, (int)r.Bottom) });
                }
            ReadValues(root, here, RectOf(h));
            // In a browser, the page is what matters: of the window around it only the address bar and Back stay.
            var web = Browsers.Contains(NameOf(pid)) ? here.Find(c => c.Role == "document") : null;
            found.AddRange(web == null ? here : here.FindAll(c => c == web || c.Password
                || web.R.Contains(c.R.X + c.R.Width / 2, c.R.Y + c.R.Height / 2)
                || c.Role == "field" || c.Name.StartsWith("Back")));
        }
        return found;
    }

    /// The text in fields, editors and pages. Password fields are excluded by the query, so they are never read.
    static void ReadValues(AutomationElement root, List<Control1> controls, Rectangle window)
    {
        var plain = new AndCondition(
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false),
            new PropertyCondition(AutomationElement.IsPasswordProperty, false),
            new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document)));
        foreach (AutomationElement e in root.FindAll(TreeScope.Descendants, plain))
        {
            var b = e.Current.BoundingRectangle;
            if (b.IsEmpty) continue;
            var r = Rectangle.FromLTRB((int)b.Left, (int)b.Top, (int)b.Right, (int)b.Bottom);
            var c = controls.Find(x => x.R == r && (x.Role == "field" || x.Role == "document" || x.Role == "list"));
            if (c == null) continue;
            object value, text;
            bool hasValue = e.TryGetCurrentPattern(ValuePattern.Pattern, out value);
            bool readOnly = hasValue && ((ValuePattern)value).Current.IsReadOnly;
            if (c.Role == "list") { if (!hasValue || readOnly) continue; c.Role = "field"; } // a box you can type in
            bool hasText = e.TryGetCurrentPattern(TextPattern.Pattern, out text);
            if (c.Role == "document" && hasText) c.Value = ((TextPattern)text).DocumentRange.GetText(3000);
            else if (hasValue) c.Value = ((ValuePattern)value).Current.Value;
            else if (hasText) c.Value = ((TextPattern)text).DocumentRange.GetText(3000);
            if (c.Value != null && c.Value.Length > 3000) c.Value = c.Value.Substring(0, 3000);
            // Something you can write in that fills most of the window is an editor; a page is read only.
            if (!readOnly && (c.Role == "document" || (long)r.Width * r.Height * 2 > (long)window.Width * window.Height)) c.Role = "editor";
        }
    }

    static T Within<T>(int ms, T fallback, Func<T> f)
    {
        var t = Task.Run(f);
        try { return t.Wait(ms) ? t.Result : fallback; }
        catch (AggregateException e) { Console.Error.WriteLine(e.InnerException.GetType().Name + ": " + e.InnerException.Message); return fallback; }
    }

    class Focus1 { public bool Password; public string Role, Name; }

    static Focus1 Focused()
    {
        // Unknown counts as a password field: typing is then handed back rather than risked.
        return Within(1500, new Focus1 { Password = true }, () =>
        {
            var f = AutomationElement.FocusedElement;
            if (f == null) return new Focus1();
            string role;
            if (!Roles.TryGetValue(f.Current.ControlType.Id, out role)) role = "other";
            return new Focus1 { Password = f.Current.IsPassword, Role = role, Name = Tidy(f.Current.Name, 80) };
        });
    }

    /// Fields first (a long page must not push a form out of the list), then controls, then plain text.
    static int Order(Control1 c) { return c.Role == "text" ? 2 : c.Role == "field" || c.Role == "password" || c.Role == "editor" || c.Role == "document" ? 0 : 1; }

    static object Capture(Dictionary<string, object> q)
    {
        var visible = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (object a in (System.Collections.IEnumerable)q["processes"]) visible.Add((string)a);
        int maxWidth = Convert.ToInt32(q["maxWidth"]);
        var screen = Screen.PrimaryScreen.Bounds;
        uint frontPid;
        IntPtr fg = Native.GetForegroundWindow();
        string front = ProcessOf(fg, out frontPid);
        bool frontVisible = visible.Contains(front);

        // What may be seen: the granted apps' windows, minus whatever lies on top of them.
        var show = new Region(Rectangle.Empty);
        var covered = new Region(Rectangle.Empty);
        foreach (var h in Windows())
        {
            uint pid;
            var r = RectOf(h);
            if (visible.Contains(ProcessOf(h, out pid)))
            {
                var part = new Region(r);
                part.Exclude(covered);
                show.Union(part);
            }
            covered.Union(r);
        }
        bool controlsRead = true;
        var controls = new List<Control1>();
        if (frontVisible)
        {
            var got = Within(4000, (List<Control1>)null, () => Controls(frontPid, front));
            // A browser builds its page's controls only once someone asks; the first answers are the window alone.
            for (int i = 0; i < 4 && got != null && Browsers.Contains(front) && !got.Exists(c => c.Role == "document"); i++)
            {
                Rest(500);
                got = Within(4000, got, () => Controls(frontPid, front));
            }
            controlsRead = got != null;
            controls = got ?? controls;
        }

        scale = Math.Min(1.0, (double)maxWidth / screen.Width);
        int w = (int)Math.Round(screen.Width * scale), hgt = (int)Math.Round(screen.Height * scale);
        byte[] png;
        using (var full = new Bitmap(screen.Width, screen.Height, PixelFormat.Format24bppRgb))
        using (var small = new Bitmap(w, hgt, PixelFormat.Format24bppRgb))
        {
            using (var raw = new Bitmap(screen.Width, screen.Height, PixelFormat.Format24bppRgb))
            using (var g = Graphics.FromImage(full))
            {
                using (var s = Graphics.FromImage(raw)) s.CopyFromScreen(screen.Location, Point.Empty, screen.Size);
                g.Clear(Color.Black);
                show.Translate(-screen.X, -screen.Y);
                g.Clip = show;
                g.DrawImageUnscaled(raw, 0, 0);
                foreach (var c in controls)
                    if (c.Password) g.FillRectangle(Brushes.Black, c.R.X - screen.X, c.R.Y - screen.Y, c.R.Width, c.R.Height);
            }
            using (var g = Graphics.FromImage(small))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(full, 0, 0, w, hgt);
            }
            using (var ms = new MemoryStream()) { small.Save(ms, ImageFormat.Png); png = ms.ToArray(); }
        }

        // Controls first, then text read-outs (a result, a status line) while there is room.
        controls.Sort((a, b) => Order(a) != Order(b) ? Order(a).CompareTo(Order(b)) : a.R.Y / 12 != b.R.Y / 12 ? a.R.Y.CompareTo(b.R.Y) : a.R.X.CompareTo(b.R.X));
        var list = new List<object>();
        foreach (var c in controls)
        {
            if (list.Count >= (c.Role == "text" ? 140 : 80)) continue;
            string name = Tidy(c.Name, 80);
            if (name == "" && c.Role != "field" && c.Role != "document" && c.Role != "editor") continue;
            var mid = new Point(c.R.X + c.R.Width / 2, c.R.Y + c.R.Height / 2);
            if (!screen.Contains(mid) || !show.IsVisible(mid.X - screen.X, mid.Y - screen.Y)) continue;
            var item = new Dictionary<string, object> {
                { "id", list.Count + 1 }, { "role", c.Role }, { "name", name },
                { "x", (int)((mid.X - screen.X) * scale) }, { "y", (int)((mid.Y - screen.Y) * scale) },
                { "w", (int)(Math.Min(c.R.Width, screen.Width) * scale) }, { "h", (int)(Math.Min(c.R.Height, screen.Height) * scale) } };
            if (c.Value != null && !c.Password) item["value"] = c.Value;
            list.Add(item);
        }
        var focus = frontVisible ? Focused() : new Focus1();
        return new Dictionary<string, object> {
            { "width", w }, { "height", hgt }, { "png", Convert.ToBase64String(png) }, { "front", front },
            { "secure", focus.Password }, { "focus", focus.Role == null ? null : new Dictionary<string, object> { { "role", focus.Role }, { "name", focus.Name } } }, { "elements", list }, { "controlsRead", controlsRead } };
    }

    // ── acting ──

    static void Send(params Native.INPUT[] i)
    {
        if (halt) throw new Exception("stopped by the user");
        if (Native.SendInput((uint)i.Length, i, Marshal.SizeOf(typeof(Native.INPUT))) != i.Length)
            throw new Exception("Windows refused the input (the window may be running as administrator)");
    }
    static Native.INPUT Key(ushort vk, ushort scan, uint flags)
    {
        var i = new Native.INPUT { type = 1 };
        i.u.ki = new Native.KEYBDINPUT { vk = vk, scan = scan, flags = flags, extra = TAG };
        return i;
    }
    static Native.INPUT Mouse(uint flags, int data)
    {
        var i = new Native.INPUT { type = 0 };
        i.u.mi = new Native.MOUSEINPUT { flags = flags, data = unchecked((uint)data), extra = TAG };
        return i;
    }
    static void MoveTo(object x, object y)
    {
        var b = Screen.PrimaryScreen.Bounds;
        var i = new Native.INPUT { type = 0 };
        i.u.mi = new Native.MOUSEINPUT {
            dx = (int)Math.Ceiling(Convert.ToInt32(x) / scale * 65536.0 / b.Width),
            dy = (int)Math.Ceiling(Convert.ToInt32(y) / scale * 65536.0 / b.Height),
            flags = 0x8001, extra = TAG };
        Send(i);
        Rest(60);
    }
    static void Rest(int ms)
    {
        for (long end = Now() + ms; Now() < end; Thread.Sleep(10))
            if (halt) throw new Exception("stopped by the user");
    }

    static readonly Dictionary<string, ushort> Keys1 = new Dictionary<string, ushort> {
        { "enter", 0x0D }, { "tab", 0x09 }, { "escape", 0x1B }, { "backspace", 0x08 }, { "delete", 0x2E }, { "space", 0x20 },
        { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 }, { "home", 0x24 }, { "end", 0x23 },
        { "pageup", 0x21 }, { "pagedown", 0x22 }, { "ctrl", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 } };
    static readonly HashSet<ushort> Extended = new HashSet<ushort> { 0x2E, 0x26, 0x28, 0x25, 0x27, 0x24, 0x23, 0x21, 0x22 };

    static void Press(System.Collections.IEnumerable names)
    {
        var vks = new List<ushort>();
        foreach (object o in names)
        {
            string n = (string)o;
            ushort vk;
            if (Keys1.TryGetValue(n, out vk)) vks.Add(vk);
            else if (n.Length == 1) vks.Add((ushort)char.ToUpperInvariant(n[0]));
            else if (n[0] == 'f') vks.Add((ushort)(0x6F + int.Parse(n.Substring(1))));
            else throw new Exception("unknown key");
        }
        var batch = new List<Native.INPUT>();
        foreach (var vk in vks) batch.Add(Key(vk, 0, Extended.Contains(vk) ? 1u : 0u));
        for (int i = vks.Count - 1; i >= 0; i--) batch.Add(Key(vks[i], 0, (Extended.Contains(vks[i]) ? 1u : 0u) | 2u));
        Send(batch.ToArray());
    }

    static void Type1(string text)
    {
        IntPtr target = Native.GetForegroundWindow();
        foreach (char c in text.Replace("\r\n", "\n"))
        {
            if (Native.GetForegroundWindow() != target) throw new Exception("another window came to the front while typing");
            if (c == '\n') Send(Key(0x0D, 0, 0), Key(0x0D, 0, 2));
            else Send(Key(0, c, 4), Key(0, c, 6));
            Rest(14); // Windows 11 Notepad drops characters sent in one burst
        }
    }

    static string TitleOf(IntPtr h) { var s = new StringBuilder(512); Native.GetWindowText(h, s, 512); return s.ToString(); }

    static void Act(Dictionary<string, object> a)
    {
        // Shift, Ctrl or Alt held by the user would turn our click or letter into something else.
        foreach (int vk in new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C })
            if ((Native.GetAsyncKeyState(vk) & 0x8000) != 0) throw new Exception("the user is holding a modifier key");
        uint page;
        IntPtr fg = Native.GetForegroundWindow();
        bool web = Browsers.Contains(ProcessOf(fg, out page));
        string title = web ? TitleOf(fg) : null;
        switch ((string)a["kind"])
        {
            case "move": MoveTo(a["x"], a["y"]); break;
            case "click":
                MoveTo(a["x"], a["y"]);
                string b = (string)a["button"];
                uint down = b == "right" ? 8u : b == "middle" ? 0x20u : 2u;
                for (int i = 0; i < Convert.ToInt32(a["count"]); i++) Send(Mouse(down, 0), Mouse(down * 2, 0));
                break;
            case "drag":
                MoveTo(a["x"], a["y"]);
                Send(Mouse(2, 0));
                try { Rest(80); MoveTo(a["toX"], a["toY"]); Rest(80); }
                finally { Native.SendInput(1, new[] { Mouse(4, 0) }, Marshal.SizeOf(typeof(Native.INPUT))); }
                break;
            case "scroll":
                MoveTo(a["x"], a["y"]);
                if (Convert.ToInt32(a["dy"]) != 0) Send(Mouse(0x800, -40 * Convert.ToInt32(a["dy"])));
                if (Convert.ToInt32(a["dx"]) != 0) Send(Mouse(0x1000, 40 * Convert.ToInt32(a["dx"])));
                break;
            case "type": Type1((string)a["text"]); break;
            case "key": Press((System.Collections.IEnumerable)a["keys"]); break;
            case "wait": Rest(Convert.ToInt32(a["ms"])); break;
            default: throw new Exception("unknown action");
        }
        if ((string)a["kind"] == "wait") return;
        Rest(350); // let the app react before the next look
        if (!web || ((string)a["kind"] != "click" && (string)a["kind"] != "key")) return;
        // A click or Enter may open another page: its title changes soon after. Look again only once it has loaded,
        // or the next step acts on the old page.
        for (int i = 0; i < 12; i++)
        {
            if (TitleOf(fg) != title) { Rest(2000); return; }
            Rest(100);
        }
    }

    static void SetState(string s)
    {
        if (s == "working")
        {
            graceUntil = Now() + 1200;
            if (state == "ended") { armed = false; halt = false; }
        }
        state = s;
        pill.Invoke((Action)(() =>
        {
            if (s == "ended") pill.Hide();
            else pill.Say(s == "working" ? "Wingman is using your PC  ·  press Esc twice to stop" : "Wingman is waiting for your OK in the chat");
        }));
    }

    static object Handle(Dictionary<string, object> q)
    {
        uint pid;
        switch ((string)q["cmd"])
        {
            case "front": return ProcessOf(Native.GetForegroundWindow(), out pid);
            case "capture": return Capture(q);
            case "state": SetState((string)q["state"]); return true;
            case "act": armed = true; Act((Dictionary<string, object>)q["action"]); return true;
            case "open": armed = true; Open((string)q["file"], (string)q["process"], (string)q["arguments"]); return true;
            case "focus": Focus((string)q["process"]); return true;
            case "close":
                IntPtr h = FindWindow((string)q["process"]);
                if (h == IntPtr.Zero) throw new Exception("the app has no open window");
                Native.PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE: the app may still ask to save
                Rest(600);
                return true;
            default: throw new Exception("unknown command");
        }
    }

    static void Serve(TextReader input)
    {
        // Commands run one at a time on a worker; "halt" is seen at once, so it ends whatever is running.
        var queue = new BlockingCollection<Dictionary<string, object>>();
        new Thread(() => { foreach (var q in queue.GetConsumingEnumerable()) Run(q); }) { IsBackground = true }.Start();
        string line;
        while ((line = input.ReadLine()) != null)
        {
            var q = (Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(line);
            if ((string)q["cmd"] == "halt") halt = true;
            else queue.Add(q);
        }
        Environment.Exit(0); // the agent is gone: never keep hooks or the pill without it
    }

    static void Run(Dictionary<string, object> q)
    {
        object id = q["id"];
        try { Emit(new Dictionary<string, object> { { "id", id }, { "ok", true }, { "value", Handle(q) } }); }
        catch (Exception e) { Emit(new Dictionary<string, object> { { "id", id }, { "ok", false }, { "error", e.Message } }); }
    }

    [STAThread]
    static void Main()
    {
        Native.SetProcessDpiAwarenessContext(new IntPtr(-4));
        output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        pill = new Pill();
        IntPtr force = pill.Handle;
        keyProc = OnKey;
        mouseProc = OnMouse;
        IntPtr mod = Native.GetModuleHandle(null);
        if (Native.SetWindowsHookEx(13, keyProc, mod, 0) == IntPtr.Zero || Native.SetWindowsHookEx(14, mouseProc, mod, 0) == IntPtr.Zero)
        {
            // Without the hooks Esc twice could not stop anything, so do not run at all.
            Emit(new Dictionary<string, object> { { "event", "fatal" }, { "error", "Windows refused the stop-key hook" } });
            return;
        }
        new Thread(() => Serve(input)) { IsBackground = true }.Start();
        Emit(new Dictionary<string, object> { { "event", "ready" } });
        Application.Run();
    }
}
