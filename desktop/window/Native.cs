using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;

namespace BotSailer {
  /// <summary>A problem the AI should read, in plain words.</summary>
  class ToolError : Exception {
    public ToolError(string message) : base(message) {}
  }

  static class Native {
    public delegate bool EnumProc(IntPtr hwnd, IntPtr param);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx, dy; public int data; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort key, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MouseInput mouse; [FieldOffset(0)] public KeyInput key; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public InputUnion data; }
    [StructLayout(LayoutKind.Sequential)] public struct FlashInfo { public uint size; public IntPtr hwnd; public uint flags, count, timeout; }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char ch);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] public static extern bool FlashWindowEx(ref FlashInfo info);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out Rect value, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmFlush();

    static readonly int ownPid = Process.GetCurrentProcess().Id;

    public static int ProcessOf(IntPtr hwnd) {
      int pid;
      GetWindowThreadProcessId(hwnd, out pid);
      return pid;
    }
    public static bool IsOwn(IntPtr hwnd) { return ProcessOf(hwnd) == ownPid; }

    public static string TitleOf(IntPtr hwnd) {
      var text = new StringBuilder(512);
      GetWindowText(hwnd, text, text.Capacity);
      return text.ToString();
    }
    public static string ClassOf(IntPtr hwnd) {
      var text = new StringBuilder(256);
      GetClassName(hwnd, text, text.Capacity);
      return text.ToString();
    }
    public static string ProgramOf(IntPtr hwnd) {
      try { using (var process = Process.GetProcessById(ProcessOf(hwnd))) return process.ProcessName; }
      catch (Exception) { return "unknown"; }
    }

    public static Rectangle FullBounds(IntPtr hwnd) {
      Rect r;
      GetWindowRect(hwnd, out r);
      return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
    }
    /// <summary>The window as the user sees it, without the invisible resize border.</summary>
    public static Rectangle VisibleBounds(IntPtr hwnd) {
      Rect r;
      if (DwmGetWindowAttribute(hwnd, 9, out r, Marshal.SizeOf(typeof(Rect))) != 0) return FullBounds(hwnd);
      return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
    }

    /// <summary>The windows a person would call open, front to back, without BotSailer.</summary>
    public static List<IntPtr> OpenWindows() {
      var found = new List<IntPtr>();
      EnumWindows((hwnd, param) => {
        int cloaked;
        if (!IsWindowVisible(hwnd) || TitleOf(hwnd).Length == 0 || IsOwn(hwnd)) return true;
        if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
        if ((GetWindowLong(hwnd, -20) & 0x80) != 0 || ClassOf(hwnd) == "Progman") return true;
        found.Add(hwnd);
        return true;
      }, IntPtr.Zero);
      return found;
    }

    /// <summary>Menus, lists and dialogs that belong to this window, front to back, and then the window itself.</summary>
    public static List<IntPtr> WithPopups(IntPtr main) {
      var found = new List<IntPtr>();
      int pid = ProcessOf(main);
      EnumWindows((hwnd, param) => {
        int cloaked;
        if (hwnd == main || !IsWindowVisible(hwnd) || ProcessOf(hwnd) != pid) return true;
        if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
        // Explorer also owns the taskbar and the desktop. Other windows with a title are separate documents.
        var kind = ClassOf(hwnd);
        if (kind == "Progman" || kind == "WorkerW" || kind.StartsWith("Shell_")) return true;
        if (TitleOf(hwnd).Length == 0 || GetAncestor(hwnd, 3) == main) found.Add(hwnd);
        return true;
      }, IntPtr.Zero);
      found.Add(main);
      return found;
    }

    public static IntPtr RootAt(int x, int y) {
      var hwnd = WindowFromPoint(new Point { X = x, Y = y });
      return hwnd == IntPtr.Zero ? hwnd : GetAncestor(hwnd, 2);
    }

    /// <summary>Windows only lets the program with the latest input change the front window.</summary>
    public static bool Focus(IntPtr hwnd) {
      if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
      for (int attempt = 0; attempt < 3; attempt++) {
        if (GetForegroundWindow() == hwnd) return true;
        int pid;
        uint front = GetWindowThreadProcessId(GetForegroundWindow(), out pid), own = GetCurrentThreadId();
        bool attached = front != 0 && front != own && AttachThreadInput(own, front, true);
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        if (attached) AttachThreadInput(own, front, false);
        if (GetForegroundWindow() != hwnd) {
          // An unassigned key counts as input and does nothing in the app in front.
          Key(0xE8, false);
          Key(0xE8, true);
          SetForegroundWindow(hwnd);
        }
        System.Threading.Thread.Sleep(120);
      }
      return GetForegroundWindow() == hwnd;
    }

    static void Send(Input input) {
      if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Input))) != 1)
        throw new ToolError("Windows refused the input. The PC may be locked or showing an administrator prompt.");
    }
    public static void Mouse(uint flags, int data) {
      Send(new Input { type = 0, data = new InputUnion { mouse = new MouseInput { flags = flags, data = data } } });
    }
    public static void Key(ushort key, bool up) {
      // Arrow, navigation and Windows keys need the extended flag, or some apps read them as the number pad.
      bool extended = (key >= 0x21 && key <= 0x28) || key == 0x2D || key == 0x2E || key == 0x5B || key == 0x5D;
      uint flags = (up ? 2u : 0u) | (extended ? 1u : 0u);
      Send(new Input { type = 1, data = new InputUnion { key = new KeyInput { key = key, scan = (ushort)MapVirtualKey(key, 0), flags = flags } } });
    }
    public static void Character(char ch) {
      Send(new Input { type = 1, data = new InputUnion { key = new KeyInput { scan = ch, flags = 4 } } });
      Send(new Input { type = 1, data = new InputUnion { key = new KeyInput { scan = ch, flags = 6 } } });
    }
  }
}
