using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using Args = System.Collections.Generic.Dictionary<string, object>;

namespace BotSailer {
  /// <summary>Runs one command at a time on its own thread, so a slow app cannot freeze the window.</summary>
  class ScreenTools {
    const int MaxEdge = 1568;

    /// <summary>What an image showed, to turn a pixel in it back into a place on the screen.</summary>
    class Shot {
      public IntPtr Window; // Zero for a screenshot of the screen.
      public Size WindowSize;
      public Rectangle Area; // Relative to the window, or to the desktop.
      public double Scale;
    }

    Shot latest;
    readonly Dictionary<string, AutomationElement> elements = new Dictionary<string, AutomationElement>();
    readonly HashSet<int> prepared = new HashSet<int>();
    IntPtr elementsWindow;
    volatile bool cancelled;
    DateTime deadline;

    /// <summary>BotSailer's own window, hidden from screenshots only while one is taken.</summary>
    public IntPtr OwnWindow;
    /// <summary>Where the pointer was last placed.</summary>
    Point target;

    public void Cancel() { cancelled = true; }

    public Args Run(string command, Args args) {
      cancelled = false;
      deadline = DateTime.UtcNow.AddMilliseconds(Number(args, "budgetMs", 18000));
      switch (command) {
        case "list_windows": return Text(ListWindows());
        case "read_window": return Text(ReadWindow(Str(args, "window"), Str(args, "query")));
        case "take_screenshot": return TakeScreenshot(args);
        case "control_computer": return Control(args);
        default: throw new ToolError("Unknown command.");
      }
    }

    static Args Text(string text) { return new Args { { "text", text } }; }
    static string Str(Args args, string key) {
      object value;
      return args.TryGetValue(key, out value) ? value as string : null;
    }
    static bool Has(Args args, string key) { return args.ContainsKey(key) && args[key] != null; }
    static double Number(Args args, string key, double fallback) {
      return Has(args, key) ? Convert.ToDouble(args[key]) : fallback;
    }

    void Check() {
      if (cancelled) throw new ToolError("Stopped by the user.");
      if (DateTime.UtcNow > deadline) throw new ToolError("Out of time. Send the remaining steps in another call.");
    }
    void Pause(int ms) {
      for (var until = DateTime.UtcNow.AddMilliseconds(ms); DateTime.UtcNow < until;) {
        Check();
        Thread.Sleep(Math.Min(50, ms));
      }
    }

    // ---- Windows ----

    static string Describe(IntPtr hwnd) { return "\"" + Native.TitleOf(hwnd) + "\" (" + Native.ProgramOf(hwnd) + ")"; }

    string ListWindows() {
      var front = Native.GetForegroundWindow();
      var lines = Native.OpenWindows().Select(hwnd => {
        var size = Native.VisibleBounds(hwnd).Size;
        return Describe(hwnd) + ", " + (Native.IsIconic(hwnd) ? "minimized" : size.Width + " x " + size.Height) +
          (hwnd == front ? ", active" : "") + ", id " + hwnd.ToInt64();
      }).ToList();
      return lines.Count == 0 ? "No open windows." : "Front to back:\n" + string.Join("\n", lines);
    }

    IntPtr FindWindow(string name) {
      var open = Native.OpenWindows();
      if (name == null) {
        var front = Native.GetForegroundWindow();
        if (open.Contains(front)) return front;
        if (open.Count == 0) throw new ToolError("No open windows.");
        return open[0];
      }
      Func<Func<IntPtr, bool>, IntPtr> first = test => open.FirstOrDefault(test);
      var found = first(h => h.ToInt64().ToString() == name);
      if (found == IntPtr.Zero) found = first(h => Same(Native.TitleOf(h), name));
      if (found == IntPtr.Zero) found = first(h => Same(Native.ProgramOf(h), name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? name.Substring(0, name.Length - 4) : name));
      if (found == IntPtr.Zero) found = first(h => Contains(Native.TitleOf(h), name));
      if (found == IntPtr.Zero)
        throw new ToolError("No open window matches \"" + name + "\". Open windows:\n" + string.Join("\n", open.Take(30).Select(Describe)));
      return found;
    }
    static bool Same(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
    static bool Contains(string text, string part) { return text != null && text.IndexOf(part, StringComparison.CurrentCultureIgnoreCase) >= 0; }

    // ---- Screenshots ----

    Args TakeScreenshot(Args args) {
      if (Has(args, "zoom")) {
        if (latest == null) throw new ToolError("Take a screenshot before zooming into it.");
        var zoom = (Args)args["zoom"];
        var part = new Rectangle(
          latest.Area.X + (int)(Number(zoom, "x", 0) / latest.Scale), latest.Area.Y + (int)(Number(zoom, "y", 0) / latest.Scale),
          (int)(Number(zoom, "width", 0) / latest.Scale), (int)(Number(zoom, "height", 0) / latest.Scale));
        part.Intersect(latest.Area);
        if (part.Width < 4 || part.Height < 4) throw new ToolError("That part is outside the latest screenshot.");
        return Capture(latest.Window, part);
      }
      if (Has(args, "window")) return Capture(FindWindow(Str(args, "window")), Rectangle.Empty);
      return Capture(IntPtr.Zero, Monitor(Has(args, "monitor") ? (int)Number(args, "monitor", 1) : 0));
    }

    /// <summary>Monitors from left to right. 0 is the main one.</summary>
    static Rectangle Monitor(int number) {
      if (number == 0) return System.Windows.Forms.Screen.PrimaryScreen.Bounds;
      var all = Monitors();
      if (number > all.Count) throw new ToolError("This PC has " + all.Count + (all.Count == 1 ? " monitor." : " monitors."));
      return all[number - 1];
    }
    static List<Rectangle> Monitors() {
      return System.Windows.Forms.Screen.AllScreens.Select(s => s.Bounds).OrderBy(b => b.X).ThenBy(b => b.Y).ToList();
    }

    /// <summary>An empty area means the whole window.</summary>
    Args Capture(IntPtr hwnd, Rectangle area) {
      Bitmap picture;
      string what;
      var shot = new Shot { Window = hwnd };
      if (hwnd != IntPtr.Zero) {
        if (!Native.IsWindow(hwnd)) throw new ToolError("That window was closed.");
        if (Native.IsIconic(hwnd)) throw new ToolError(Describe(hwnd) + " is minimized. Use control_computer with the focus action first.");
        if (Native.IsHungAppWindow(hwnd)) throw new ToolError(Describe(hwnd) + " is not responding.");
        var bounds = Native.VisibleBounds(hwnd);
        shot.WindowSize = bounds.Size;
        shot.Area = area.IsEmpty ? new Rectangle(Point.Empty, bounds.Size) : area;
        shot.Area.Intersect(new Rectangle(Point.Empty, bounds.Size));
        if (shot.Area.Width < 1 || shot.Area.Height < 1) throw new ToolError("The window changed size. Take a new screenshot.");
        picture = CaptureWindow(hwnd, bounds, shot.Area);
        what = Describe(hwnd);
      } else {
        shot.Area = area;
        picture = CaptureScreen(area);
        var all = Monitors();
        int number = all.FindIndex(m => m.Contains(area.Location));
        what = "Monitor " + (number + 1) + " of " + all.Count;
      }
      using (picture) {
        shot.Scale = Math.Min(1, (double)MaxEdge / Math.Max(picture.Width, picture.Height));
        var size = new Size(Math.Max(1, (int)Math.Round(picture.Width * shot.Scale)), Math.Max(1, (int)Math.Round(picture.Height * shot.Scale)));
        latest = shot;
        return new Args {
          { "text", "Screenshot of " + what + ", " + size.Width + " x " + size.Height + " pixels. Positions for control_computer are pixels in this image." },
          { "image", Convert.ToBase64String(Encode(picture, size)) },
        };
      }
    }

    Bitmap CaptureScreen(Rectangle area) {
      var bitmap = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
      // The AI should see the apps behind BotSailer. It cannot use this window anyway.
      bool hide = OwnWindow != IntPtr.Zero && !Native.IsIconic(OwnWindow) && Native.FullBounds(OwnWindow).IntersectsWith(area);
      try {
        if (hide) {
          Native.SetWindowDisplayAffinity(OwnWindow, 0x11);
          for (int i = 0; i < 3; i++) Native.DwmFlush();
        }
        using (var graphics = Graphics.FromImage(bitmap)) graphics.CopyFromScreen(area.Location, Point.Empty, area.Size);
        return bitmap;
      } catch (Exception) {
        bitmap.Dispose();
        throw new ToolError("Windows did not allow a screenshot. The PC may be locked or showing an administrator prompt.");
      } finally {
        if (hide) Native.SetWindowDisplayAffinity(OwnWindow, 0);
      }
    }

    /// <summary>Also works while other windows cover it.</summary>
    Bitmap CaptureWindow(IntPtr hwnd, Rectangle visible, Rectangle area) {
      var full = Native.FullBounds(hwnd);
      using (var bitmap = new Bitmap(Math.Max(1, full.Width), Math.Max(1, full.Height), PixelFormat.Format24bppRgb)) {
        bool drawn;
        using (var graphics = Graphics.FromImage(bitmap)) {
          var dc = graphics.GetHdc();
          drawn = Native.PrintWindow(hwnd, dc, 2);
          graphics.ReleaseHdc(dc);
        }
        // Some apps draw nothing here. If the window is in front, its place on the screen shows the same.
        if ((!drawn || IsBlank(bitmap)) && Native.GetForegroundWindow() == hwnd)
          return CaptureScreen(new Rectangle(visible.X + area.X, visible.Y + area.Y, area.Width, area.Height));
        if (!drawn) throw new ToolError("This window cannot be captured. Take a screenshot of the whole screen instead.");
        var part = new Rectangle(visible.X - full.X + area.X, visible.Y - full.Y + area.Y, area.Width, area.Height);
        part.Intersect(new Rectangle(Point.Empty, bitmap.Size));
        return bitmap.Clone(part, PixelFormat.Format24bppRgb);
      }
    }
    static bool IsBlank(Bitmap bitmap) {
      var first = bitmap.GetPixel(bitmap.Width / 2, bitmap.Height / 2);
      for (int i = 1; i < 20; i++)
        for (int j = 1; j < 20; j++)
          if (bitmap.GetPixel(bitmap.Width * i / 20, bitmap.Height * j / 20) != first) return false;
      return true;
    }

    static byte[] Encode(Bitmap picture, Size size) {
      using (var scaled = new Bitmap(size.Width, size.Height, PixelFormat.Format24bppRgb))
      using (var options = new EncoderParameters(1))
      using (var stream = new MemoryStream()) {
        using (var graphics = Graphics.FromImage(scaled)) {
          graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
          graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
          graphics.DrawImage(picture, new Rectangle(Point.Empty, size));
        }
        options.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 85L);
        scaled.Save(stream, ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg"), options);
        return stream.ToArray();
      }
    }

    // ---- Reading a window ----

    static readonly HashSet<ControlType> containers = new HashSet<ControlType> {
      ControlType.Pane, ControlType.Group, ControlType.Custom, ControlType.Window, ControlType.TitleBar, ControlType.ToolBar,
      ControlType.Separator, ControlType.Thumb, ControlType.ScrollBar, ControlType.Header, ControlType.Table,
    };

    string ReadWindow(string name, string query) {
      var hwnd = FindWindow(name);
      if (Native.IsHungAppWindow(hwnd)) throw new ToolError(Describe(hwnd) + " is not responding.");
      if (Native.IsIconic(hwnd)) throw new ToolError(Describe(hwnd) + " is minimized. Use control_computer with the focus action first.");
      if (Native.ClassOf(hwnd).StartsWith("Chrome_WidgetWin") && prepared.Add(Native.ProcessOf(hwnd))) {
        // Chromium and Electron apps build this list only after someone first asks for it.
        try { AutomationElement.FromHandle(hwnd).FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document)); }
        catch (Exception) {}
        Pause(1200);
      }
      elements.Clear();
      elementsWindow = hwnd;
      var lines = new List<string>();
      int hidden = 0, visited = 0;
      bool complete = true;
      var until = DateTime.UtcNow.AddSeconds(9);
      var request = new CacheRequest { TreeScope = TreeScope.Element };
      foreach (var property in new AutomationProperty[] {
        AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.IsEnabledProperty,
        AutomationElement.IsOffscreenProperty, AutomationElement.IsPasswordProperty, AutomationElement.HasKeyboardFocusProperty,
        AutomationElement.IsKeyboardFocusableProperty, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty,
        SelectionItemPattern.IsSelectedProperty,
      }) request.Add(property);

      var stack = new Stack<KeyValuePair<AutomationElement, string>>();
      using (request.Activate()) {
        stack.Push(new KeyValuePair<AutomationElement, string>(AutomationElement.FromHandle(hwnd), ""));
        while (stack.Count > 0) {
          Check();
          if (lines.Count >= 300 || ++visited > 5000 || DateTime.UtcNow > until) { complete = false; break; }
          var entry = stack.Pop();
          string own;
          try {
            own = Shorten(entry.Key.Cached.Name, 300);
            var children = entry.Key.FindAll(TreeScope.Children, Automation.ControlViewCondition);
            if (visited > 1) {
              var line = DescribeElement(entry.Key, own, entry.Value, children.Count == 0);
              if (line != null && query != null && !Contains(line, query)) line = null;
              if (line != null && query == null && entry.Key.Cached.IsOffscreen) { hidden++; line = null; }
              if (line != null) {
                var id = "e" + (elements.Count + 1);
                elements[id] = entry.Key;
                lines.Add(id + " " + line);
              }
            }
            for (int i = children.Count - 1; i >= 0; i--) stack.Push(new KeyValuePair<AutomationElement, string>(children[i], own));
          } catch (ElementNotAvailableException) {
          } catch (System.Runtime.InteropServices.COMException) {
          } catch (InvalidOperationException) {
          }
        }
      }
      var text = new StringBuilder("Window " + Describe(hwnd));
      if (lines.Count == 0)
        text.Append(query == null ? "\nThis app does not describe its contents. Use take_screenshot instead." : "\nNothing contains \"" + query + "\".");
      foreach (var line in lines) text.Append('\n').Append(line);
      if (hidden > 0) text.Append("\n[" + hidden + " more are scrolled out of view. Use query to find them.]");
      if (!complete) text.Append("\n[List cut off. Use query to find other entries.]");
      return text.ToString();
    }

    static string Shorten(string text, int length) {
      text = (text ?? "").Replace('\r', ' ').Replace('\n', ' ').Trim();
      return text.Length > length ? text.Substring(0, length) + "…" : text;
    }

    static string DescribeElement(AutomationElement element, string name, string parentName, bool isLeaf) {
      var info = element.Cached;
      var type = info.ControlType;
      // Buttons and list entries repeat their label as a separate text.
      if (type == ControlType.Text && (name.Length == 0 || name == parentName)) return null;
      if (containers.Contains(type) && (name.Length == 0 || !info.IsKeyboardFocusable)) return null;
      var value = info.IsPassword ? "(hidden)" : Shorten(element.GetCachedPropertyValue(ValuePattern.ValueProperty) as string, 200);
      object pattern;
      // Large text fields, such as the one in Notepad, only offer their text this way.
      if (value.Length == 0 && isLeaf && !info.IsPassword && (type == ControlType.Document || type == ControlType.Edit) &&
          element.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
        value = Shorten(((TextPattern)pattern).DocumentRange.GetText(2000), 2000);
      if (name.Length == 0 && value.Length == 0 && !info.IsKeyboardFocusable && type != ControlType.Button) return null;
      var text = type.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant();
      if (name.Length > 0) text += " \"" + name + "\"";
      if (value.Length > 0 && value != name) text += " = \"" + value + "\"";
      // Ignore default values: an element without the pattern is neither on nor off.
      var toggle = element.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true);
      if (toggle is ToggleState) text += (ToggleState)toggle == ToggleState.On ? " [on]" : " [off]";
      var selected = element.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
      if (selected is bool && (bool)selected) text += " [selected]";
      if (!info.IsEnabled) text += " [disabled]";
      if (info.HasKeyboardFocus) text += " [focused]";
      return text;
    }

    // ---- Mouse and keyboard ----

    Args Control(Args args) {
      var steps = ((System.Collections.IEnumerable)args["actions"]).Cast<Args>().ToList();
      var done = new List<string>();
      string problem = null;
      Native.Point? left = null;
      foreach (var step in steps) {
        try {
          Check();
          Native.Point now;
          Native.GetCursorPos(out now);
          if (left != null && Math.Abs(now.X - left.Value.X) + Math.Abs(now.Y - left.Value.Y) > 40)
            throw new ToolError("The user moved the mouse, so BotSailer stopped.");
          done.Add(Perform(step));
          Native.GetCursorPos(out now);
          left = now;
          Pause(120);
        } catch (Exception error) {
          problem = "Step " + (done.Count + 1) + " of " + steps.Count + " (" + Str(step, "action") + ") failed: " +
            (error is ToolError ? error.Message : "Windows reported: " + error.Message);
          break;
        }
      }
      var text = done.Count > 0 ? "Done: " + string.Join(", ", done) + "." : "";
      if (problem != null) text += (text.Length > 0 ? "\n" : "") + problem;
      var result = Text(text);
      if (problem != null) result["failed"] = true;
      if (!cancelled && !(Has(args, "screenshot") && !(bool)args["screenshot"])) {
        try {
          deadline = deadline.AddSeconds(1.5);
          Pause(450); // Let the app react first.
          var shot = CaptureAfterwards();
          result["text"] = text + "\n" + shot["text"];
          result["image"] = shot["image"];
        } catch (ToolError error) {
          result["text"] = text + "\nNo new screenshot: " + error.Message;
        }
      }
      return result;
    }

    /// <summary>The same view as before, so the AI can compare. A new dialog or window in front takes over.</summary>
    Args CaptureAfterwards() {
      if (latest != null && latest.Window == IntPtr.Zero) return Capture(IntPtr.Zero, latest.Area);
      var front = FindWindow(null);
      if (latest != null && latest.Window == front && latest.WindowSize == Native.VisibleBounds(front).Size) return Capture(front, latest.Area);
      return Capture(front, Rectangle.Empty);
    }

    string Perform(Args step) {
      var action = Str(step, "action");
      switch (action) {
        case "wait":
          Pause((int)(Number(step, "seconds", 1) * 1000));
          return "waited";
        case "focus": {
          var hwnd = FindWindow(Str(step, "window"));
          BringForward(hwnd);
          return "focused " + Describe(hwnd);
        }
        case "type": {
          var where = InputTarget();
          Type(Str(step, "text"));
          return "typed " + Str(step, "text").Length + " characters into " + where;
        }
        case "press": {
          var where = InputTarget();
          Press(Str(step, "keys"));
          return "pressed " + Str(step, "keys") + " in " + where;
        }
        case "scroll":
          if (Has(step, "x") || Has(step, "element")) MoveTo(step, "x", "y");
          else {
            var bounds = Native.VisibleBounds(FindWindow(null));
            MoveTo(new Point(bounds.X + bounds.Width / 2, bounds.Y + bounds.Height / 2), IntPtr.Zero);
          }
          int amount = (int)Number(step, "amount", 0);
          for (int i = 0; i < Math.Abs(amount); i++) {
            Native.Mouse(0x0800, amount > 0 ? -120 : 120);
            Pause(15);
          }
          return "scrolled";
        case "move":
          return "moved to " + MoveTo(step, "x", "y");
        case "drag": {
          MoveTo(step, "x", "y");
          bool swap = Native.GetSystemMetrics(23) != 0;
          var end = InShot(step, "to_x", "to_y");
          var start = System.Windows.Forms.Cursor.Position;
          Native.Mouse(swap ? 0x0008u : 0x0002u, 0);
          try {
            for (int i = 1; i <= 20; i++) {
              Pause(12);
              Native.SetCursorPos(start.X + (end.X - start.X) * i / 20, start.Y + (end.Y - start.Y) * i / 20);
            }
            Pause(80);
          } finally {
            Native.Mouse(swap ? 0x0010u : 0x0004u, 0);
          }
          return "dragged";
        }
        default: {
          var where = MoveTo(step, "x", "y");
          // With swapped buttons Windows treats the physical right button as the main one.
          bool right = (action == "right_click") != (Native.GetSystemMetrics(23) != 0);
          for (int i = 0; i < (action == "double_click" ? 2 : 1); i++) {
            if (!OnTarget()) throw new ToolError("The user moved the mouse, so BotSailer did not click.");
            Native.Mouse(right ? 0x0008u : 0x0002u, 0);
            Thread.Sleep(30);
            Native.Mouse(right ? 0x0010u : 0x0004u, 0);
            if (!OnTarget()) throw new ToolError("The user moved the mouse during the click. Check what happened before you go on.");
            Thread.Sleep(40);
          }
          return action.Replace('_', ' ') + " on " + where;
        }
      }
    }

    void BringForward(IntPtr hwnd) {
      if (!Native.IsWindow(hwnd)) throw new ToolError("That window was closed.");
      if (!Native.Focus(hwnd)) throw new ToolError("Windows did not let BotSailer bring " + Describe(hwnd) + " to the front.");
    }

    Point InShot(Args step, string xName, string yName) {
      if (latest == null) throw new ToolError("Take a screenshot first, so the position is known. Or use element from read_window.");
      double x = Number(step, xName, 0), y = Number(step, yName, 0);
      if (x < 0 || y < 0 || x > latest.Area.Width * latest.Scale || y > latest.Area.Height * latest.Scale)
        throw new ToolError(x + ", " + y + " is outside the latest screenshot.");
      var origin = Point.Empty;
      if (latest.Window != IntPtr.Zero) {
        if (!Native.IsWindow(latest.Window)) throw new ToolError("The window in the latest screenshot was closed. Take a new one.");
        BringForward(latest.Window);
        var bounds = Native.VisibleBounds(latest.Window);
        if (bounds.Size != latest.WindowSize) throw new ToolError("The window changed size. Take a new screenshot.");
        origin = bounds.Location;
      }
      return new Point(origin.X + latest.Area.X + (int)(x / latest.Scale), origin.Y + latest.Area.Y + (int)(y / latest.Scale));
    }

    string MoveTo(Args step, string xName, string yName) {
      if (!Has(step, "element")) {
        var point = InShot(step, xName, yName);
        return MoveTo(point, latest.Window);
      }
      var id = Str(step, "element");
      AutomationElement element;
      if (!elements.TryGetValue(id, out element)) throw new ToolError("There is no " + id + " in the latest read_window result.");
      BringForward(elementsWindow);
      try {
        if (element.Current.IsOffscreen) {
          object pattern;
          if (element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) {
            ((ScrollItemPattern)pattern).ScrollIntoView();
            Pause(300);
          }
        }
        System.Windows.Point clickable;
        var box = element.Current.BoundingRectangle;
        if (box.IsEmpty || box.Width < 1 || box.Height < 1) throw new ToolError(id + " is not visible. Scroll to it first.");
        // The middle is where a person clicks. Some apps report a clickable point in a corner.
        clickable = new System.Windows.Point(box.X + box.Width / 2, box.Y + box.Height / 2);
        var inside = Native.VisibleBounds(elementsWindow);
        if (!inside.Contains((int)clickable.X, (int)clickable.Y) && !element.TryGetClickablePoint(out clickable))
          throw new ToolError(id + " is outside the visible part of the window. Scroll to it first.");
        MoveTo(new Point((int)clickable.X, (int)clickable.Y), elementsWindow);
        return id + " \"" + Shorten(element.Current.Name, 60) + "\"";
      } catch (ElementNotAvailableException) {
        throw new ToolError(id + " no longer exists. Read the window again.");
      }
    }

    string MoveTo(Point point, IntPtr expected) {
      var root = Native.RootAt(point.X, point.Y);
      if (root != IntPtr.Zero && Native.IsOwn(root)) {
        // The AI must never press BotSailer's own buttons. It did not see this window either, so step aside.
        Native.ShowWindow(root, 6);
        Pause(350);
        root = Native.RootAt(point.X, point.Y);
        if (root != IntPtr.Zero && Native.IsOwn(root)) throw new ToolError("The BotSailer window is in the way. The AI cannot use it.");
      }
      // Menus and lists of the same app are separate windows.
      if (expected != IntPtr.Zero && root != expected && Native.ProcessOf(root) != Native.ProcessOf(expected))
        throw new ToolError(Describe(root) + " covers that spot.");
      Check();
      Native.Point now;
      if (!Native.SetCursorPos(point.X, point.Y) || !Native.GetCursorPos(out now) || Math.Abs(now.X - point.X) + Math.Abs(now.Y - point.Y) > 4)
        throw new ToolError("Windows did not let BotSailer move the mouse. The PC may be locked or showing an administrator prompt.");
      target = point;
      Pause(60);
      return Describe(root);
    }

    bool OnTarget() {
      Native.Point now;
      return Native.GetCursorPos(out now) && Math.Abs(now.X - target.X) + Math.Abs(now.Y - target.Y) <= 6;
    }

    string InputTarget() {
      var front = Native.GetForegroundWindow();
      if (front == IntPtr.Zero || Native.IsOwn(front)) throw new ToolError("No app is active. Click in it or use the focus action first.");
      return Describe(front);
    }

    void Type(string text) {
      foreach (var ch in text.Replace("\r\n", "\n")) {
        Check();
        if (Native.IsOwn(Native.GetForegroundWindow())) throw new ToolError("The BotSailer window became active, so typing stopped.");
        if (ch == '\n') Tap(0x0D);
        else if (ch == '\t') Tap(0x09);
        else Native.Character(ch);
        Thread.Sleep(4);
      }
    }

    static readonly Dictionary<string, ushort> keyNames = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
      { "ctrl", 0x11 }, { "control", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 }, { "win", 0x5B }, { "windows", 0x5B }, { "meta", 0x5B }, { "cmd", 0x5B },
      { "enter", 0x0D }, { "return", 0x0D }, { "tab", 0x09 }, { "esc", 0x1B }, { "escape", 0x1B }, { "space", 0x20 }, { "backspace", 0x08 },
      { "delete", 0x2E }, { "del", 0x2E }, { "insert", 0x2D }, { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 },
      { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 }, { "arrowleft", 0x25 }, { "arrowup", 0x26 }, { "arrowright", 0x27 },
      { "arrowdown", 0x28 }, { "menu", 0x5D }, { "printscreen", 0x2C }, { "capslock", 0x14 }, { "plus", 0xBB }, { "minus", 0xBD },
    };

    static List<ushort> ParseChord(string chord) {
      var keys = new List<ushort>();
      // "ctrl++" means Ctrl and the plus key.
      var parts = (chord.EndsWith("++") ? chord.Substring(0, chord.Length - 1) + "plus" : chord == "+" ? "plus" : chord).Split('+');
      foreach (var part in parts) {
        ushort key;
        int number;
        if (keyNames.TryGetValue(part, out key)) keys.Add(key);
        else if (part.Length > 1 && (part[0] == 'f' || part[0] == 'F') && int.TryParse(part.Substring(1), out number) && number >= 1 && number <= 24)
          keys.Add((ushort)(0x6F + number));
        else if (part.Length == 1 && Native.VkKeyScan(char.ToLowerInvariant(part[0])) != -1) {
          short code = Native.VkKeyScan(char.ToLowerInvariant(part[0]));
          if ((code & 0x100) != 0 && !keys.Contains(0x10)) keys.Add(0x10);
          keys.Add((ushort)(code & 0xFF));
        } else throw new ToolError("Unknown key \"" + part + "\" in \"" + chord + "\". Use the type action for text.");
      }
      return keys;
    }

    void Press(string keys) {
      var chords = keys.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries).Select(ParseChord).ToList();
      if (chords.Count == 0) throw new ToolError("No keys given.");
      foreach (var chord in chords) {
        Check();
        if (Native.IsOwn(Native.GetForegroundWindow())) throw new ToolError("The BotSailer window became active, so key presses stopped.");
        int pressed = 0;
        try {
          foreach (var key in chord) { Native.Key(key, false); pressed++; Thread.Sleep(8); }
        } finally {
          // Never leave Ctrl or Alt held down.
          while (pressed > 0) Native.Key(chord[--pressed], true);
        }
        Pause(50);
      }
    }
    static void Tap(ushort key) { Native.Key(key, false); Native.Key(key, true); }
  }
}
