using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using Args = System.Collections.Generic.Dictionary<string, object>;

[assembly: AssemblyTitle("BotSailer")]
[assembly: AssemblyProduct("BotSailer")]
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

namespace BotSailer {
  /// <summary>
  /// The window for desktop/windows-launcher.mjs. Reads and writes one JSON object per line, holds no decisions
  /// of its own and ends when its input ends.
  /// </summary>
  static class App {
    static readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    static readonly ScreenTools tools = new ScreenTools();
    static readonly MediaTools media = new MediaTools();
    static readonly BlockingCollection<Args> commands = new BlockingCollection<Args>();
    static readonly HashSet<int> cancelled = new HashSet<int>();
    static int running;

    static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength = int.MaxValue }; }

    public static void Send(Args message) {
      var line = Json().Serialize(message);
      lock (output) {
        try { output.WriteLine(line); } catch (IOException) {}
      }
    }

    [STAThread]
    static void Main(string[] args) {
      var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
      var window = new MainWindow(StopRunning);
      if (!args.Contains("--hidden")) {
        window.View.Show();
        tools.OwnWindow = new WindowInteropHelper(window.View).Handle;
      }
      var worker = new Thread(RunCommands) { IsBackground = true };
      worker.SetApartmentState(ApartmentState.MTA);
      worker.Start();
      new Thread(() => ReadInput(app, window)) { IsBackground = true }.Start();
      app.Run();
    }

    static void StopRunning() {
      lock (cancelled) if (running != 0) CancelRunning();
    }

    static void CancelRunning() {
      tools.Cancel();
      media.Cancel();
    }

    static void ReadInput(Application app, MainWindow window) {
      using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false))) {
        string line;
        while ((line = input.ReadLine()) != null) {
          var message = Json().Deserialize<Args>(line);
          switch (message["type"] as string) {
            case "command": commands.Add(message); break;
            case "cancel":
              lock (cancelled) {
                int id = (int)message["id"];
                if (running == id) CancelRunning(); else cancelled.Add(id);
              }
              break;
            default: app.Dispatcher.BeginInvoke(new Action(() => window.Apply(message))); break;
          }
        }
      }
      app.Dispatcher.BeginInvoke(new Action(app.Shutdown));
    }

    static void RunCommands() {
      foreach (var message in commands.GetConsumingEnumerable()) {
        int id = (int)message["id"];
        bool skip;
        lock (cancelled) {
          running = id;
          skip = cancelled.Remove(id);
        }
        var reply = new Args { { "reply", id } };
        try {
          if (skip) throw new ToolError("Stopped by the user.");
          var command = (string)message["command"];
          reply["result"] = MediaTools.Handles(command) ? media.Run(command, message) : tools.Run(command, message);
        } catch (ToolError error) {
          reply["error"] = error.Message;
        } catch (Exception error) {
          reply["error"] = "Windows reported: " + error.Message;
        }
        lock (cancelled) running = 0;
        Send(reply);
      }
    }
  }

  class MainWindow {
    public readonly Window View;
    readonly Dictionary<string, ToggleButton> switches = new Dictionary<string, ToggleButton>();
    readonly ToggleButton administrator;
    readonly bool elevated;
    readonly Action stopRunning;
    readonly TextBlock statusText, notice, projectName, projectPath, activityEmpty, requestTitle, requestSource, requestWarning, footer, versionText, setupNote;
    readonly System.Windows.Shapes.Ellipse statusDot;
    readonly StackPanel activityList;
    readonly Button chooseProject, allow, always, decline, allOff, update, openSetup;
    readonly FrameworkElement requestCard, activityCard, setupCard, includeLabel;
    readonly TextBox requestDetails;
    readonly ScaleTransform timeScale;
    IntPtr handle;
    bool busyPort, applying, setupOpen;
    int requestId, connections;
    string extensionFolder;
    DateTime requestShown;

    T Find<T>(string name) where T : class {
      var found = View.FindName(name) as T;
      if (found == null) throw new InvalidOperationException("Window.xaml has no " + name);
      return found;
    }
    static Stream Resource(string name) { return Assembly.GetExecutingAssembly().GetManifestResourceStream(name); }
    Brush Color(string key) { return (Brush)View.FindResource(key); }

    public MainWindow(Action stopRunning) {
      this.stopRunning = stopRunning;
      using (var xaml = Resource("Window.xaml")) View = (Window)XamlReader.Load(xaml);
      var icon = BitmapFrame.Create(Resource("icon.png"), BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
      View.Icon = icon;
      Find<Image>("Logo").Source = icon;
      statusText = Find<TextBlock>("StatusText");
      statusDot = Find<System.Windows.Shapes.Ellipse>("StatusDot");
      notice = Find<TextBlock>("Notice");
      projectName = Find<TextBlock>("ProjectName");
      projectPath = Find<TextBlock>("ProjectPath");
      activityEmpty = Find<TextBlock>("ActivityEmpty");
      activityList = Find<StackPanel>("ActivityList");
      activityCard = Find<FrameworkElement>("ActivityCard");
      includeLabel = Find<FrameworkElement>("IncludeLabel");
      requestCard = Find<FrameworkElement>("RequestCard");
      requestTitle = Find<TextBlock>("RequestTitle");
      requestSource = Find<TextBlock>("RequestSource");
      requestWarning = Find<TextBlock>("RequestWarning");
      requestDetails = Find<TextBox>("RequestDetails");
      timeScale = Find<ScaleTransform>("TimeScale");
      footer = Find<TextBlock>("Footer");
      versionText = Find<TextBlock>("VersionText");
      setupNote = Find<TextBlock>("SetupNote");
      setupCard = Find<FrameworkElement>("SetupCard");
      openSetup = Find<Button>("OpenSetup");
      update = Find<Button>("Update");
      chooseProject = Find<Button>("ChooseProject");
      allow = Find<Button>("Allow");
      always = Find<Button>("Always");
      decline = Find<Button>("Decline");
      allOff = Find<Button>("AllOff");
      administrator = Find<ToggleButton>("Administrator");
      using (var identity = WindowsIdentity.GetCurrent())
        elevated = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
      administrator.IsChecked = elevated;
      if (elevated) {
        View.Title += " (Administrator)";
        administrator.Tag = "Running as administrator. Turn off to restart through Windows Explorer.";
      }
      administrator.Checked += ChangePermissions;
      administrator.Unchecked += ChangePermissions;

      foreach (var name in new[] { "Autonomous", "AnyPath", "Everything", "Screen", "Control" }) {
        var key = name.ToLowerInvariant();
        var toggle = Find<ToggleButton>(name);
        System.Windows.Automation.AutomationProperties.SetHelpText(toggle, (string)toggle.Tag);
        // Not Click: screen readers flip a switch without one.
        RoutedEventHandler changed = (s, e) => {
          if (!applying) App.Send(new Args { { "type", "switch" }, { "name", key }, { "on", toggle.IsChecked == true } });
        };
        toggle.Checked += changed;
        toggle.Unchecked += changed;
        switches[key] = toggle;
      }
      var switchScroll = Find<ScrollViewer>("SwitchScroll");
      View.SizeChanged += (s, e) => switchScroll.MaxHeight = Math.Max(140, View.ActualHeight - 390);
      Find<Button>("ClearActivity").Click += (s, e) => App.Send(new Args { { "type", "clearActivity" } });
      allOff.Click += (s, e) => StopAll();
      chooseProject.Click += (s, e) => {
        if (busyPort) App.Send(new Args { { "type", "retry" } });
        else ChooseProject();
      };
      allow.Click += (s, e) => Answer("allow");
      always.Click += (s, e) => Answer("always");
      decline.Click += (s, e) => Answer("decline");
      update.Click += (s, e) => App.Send(new Args { { "type", "update" } });
      openSetup.Click += (s, e) => ShowSetup(true);
      Find<Button>("CloseSetup").Click += (s, e) => ShowSetup(false);
      Find<Button>("CopyFolder").Click += (s, e) => {
        if (Copy(extensionFolder)) setupNote.Text = "Copied: " + extensionFolder;
      };
      AddBrowsers(Find<Panel>("Browsers"));
      View.SourceInitialized += OnReady;
      View.SizeToContent = SizeToContent.Manual;
      View.MaxHeight = SystemParameters.WorkArea.Height;
      if (View.Height > View.MaxHeight) View.Height = View.MaxHeight;
      View.SizeChanged += (s, e) => ShowLowerCard();
      View.StateChanged += (s, e) => View.MaxHeight = View.WindowState == WindowState.Maximized ? double.PositiveInfinity : SystemParameters.WorkArea.Height;
      ShowSwitches(new Args());
    }

    void OnReady(object sender, EventArgs e) {
      handle = new WindowInteropHelper(View).Handle;
      int dark = 1;
      Native.DwmSetWindowAttribute(handle, 20, ref dark, 4);
      HwndSource.FromHwnd(handle).AddHook(OnMessage);
      // Ctrl+Alt+Backspace, without repeats while it is held.
      bool hasKey = Native.RegisterHotKey(handle, 1, 0x4000 | 1 | 2, 0x08);
      footer.Text = hasKey ? "Ctrl+Alt+Backspace stops the AI and resets approvals." : "Close this window to stop the AI.";
    }

    IntPtr OnMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam, ref bool handled) {
      if (message == 0x0312) StopAll();
      return IntPtr.Zero;
    }

    void StopAll() {
      stopRunning();
      App.Send(new Args { { "type", "stop" } });
    }

    void Answer(string choice) {
      // The card can appear just as someone clicks in this area. Ignore a click that came too early to be meant.
      if (requestId == 0 || (choice != "decline" && DateTime.UtcNow - requestShown < TimeSpan.FromMilliseconds(500))) return;
      App.Send(new Args { { "type", "answer" }, { "id", requestId }, { "choice", choice } });
    }

    void ChooseProject() {
      string folder = null;
      try {
        folder = FolderPicker.Show(handle, projectPath.Tag as string);
      } catch (COMException) {
        using (var picker = new System.Windows.Forms.FolderBrowserDialog())
          if (picker.ShowDialog() == System.Windows.Forms.DialogResult.OK) folder = picker.SelectedPath;
      }
      if (folder != null) App.Send(new Args { { "type", "project" }, { "path", folder } });
    }

    static string Str(Args args, string key) {
      object value;
      return args.TryGetValue(key, out value) ? value as string : null;
    }

    void ChangePermissions(object sender, RoutedEventArgs e) {
      if (administrator.IsChecked == elevated) return;
      administrator.IsChecked = elevated;
      string prompt = elevated ? "Restart BotSailer with standard Windows permissions?" :
        "Restart BotSailer as administrator for this session? Approved commands will have administrator rights.";
      if (MessageBox.Show(View, prompt + "\n\nThis stops current work and resets all approval switches.",
          "BotSailer permissions", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes) return;
      administrator.IsEnabled = false;
      App.Send(new Args { { "type", "restartPermissions" } });
    }

    void Relaunch(string executable) {
      try {
        // A direct child would inherit our elevated token. Ask the desktop shell to reopen the EXE instead.
        var start = elevated
          ? new System.Diagnostics.ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"),
              "\"" + executable + "\"") { UseShellExecute = false }
          : new System.Diagnostics.ProcessStartInfo(executable) { UseShellExecute = true, Verb = "runas" };
        using (System.Diagnostics.Process.Start(start)) {}
        View.Close();
      } catch (Exception error) {
        administrator.IsEnabled = true;
        App.Send(new Args { { "type", "restartCancelled" } });
        var win = error as System.ComponentModel.Win32Exception;
        if (win == null || win.NativeErrorCode != 1223)
          MessageBox.Show(View, error.Message, "Could not restart BotSailer", MessageBoxButton.OK, MessageBoxImage.Error);
      }
    }

    public void Apply(Args message) {
      switch (Str(message, "type")) {
        case "permissions": administrator.IsEnabled = (bool)message["available"]; break;
        case "relaunch": Relaunch(Str(message, "executable")); break;
        case "state": ShowState(message); break;
        case "request": ShowRequest(message); break;
        case "cleared":
          if (details != null) details.Close();
          activityList.Children.Clear();
          activityEmpty.Visibility = Visibility.Visible;
          break;
        case "details": ShowDetails(message); break;
        case "activity": ShowActivity(message); break;
        case "extension": ShowExtension(message); break;
        case "open": Start(Str(message, "address"), null); break;
        case "update":
          versionText.Text = Str(message, "text");
          update.Content = Str(message, "action");
          update.IsEnabled = (bool)message["enabled"];
          break;
      }
    }

    void ShowExtension(Args message) {
      extensionFolder = Str(message, "folder");
      var error = Str(message, "error");
      openSetup.Visibility = extensionFolder != null || error != null ? Visibility.Visible : Visibility.Collapsed;
      Find<Button>("CopyFolder").IsEnabled = extensionFolder != null;
      if (error != null) {
        setupNote.Text = error;
        setupNote.Foreground = Color("Red");
      }
      ShowSetup(openSetup.Visibility == Visibility.Visible && (bool)message["wanted"]);
    }

    void ShowSetup(bool open) {
      setupOpen = open;
      ShowLowerCard();
    }

    void ShowLowerCard() {
      Func<bool, Visibility> when = shown => shown ? Visibility.Visible : Visibility.Collapsed;
      bool waiting = requestId != 0;
      requestCard.Visibility = when(waiting);
      setupCard.Visibility = when(!waiting && setupOpen);
      activityCard.Visibility = when(!waiting && !setupOpen);
      // On a low window the switches would leave no room to read what is being asked. Cover them.
      bool low = View.ActualHeight < 800;
      foreach (var card in new[] { requestCard, setupCard }) {
        Grid.SetRow(card, low ? 2 : 3);
        Grid.SetRowSpan(card, low ? 2 : 1);
      }
      Find<FrameworkElement>("SwitchScroll").Visibility = low && (waiting || setupOpen) ? Visibility.Hidden : Visibility.Visible;
    }

    /// <summary>
    /// Browsers let only their user add an extension from a folder, and they ignore addresses such as
    /// chrome://extensions from other programs. So this opens the browser with the address ready to paste.
    /// </summary>
    void AddBrowsers(Panel panel) {
      foreach (var browser in new[] {
        new[] { "Brave", "brave.exe", "brave://extensions" },
        new[] { "Chrome", "chrome.exe", "chrome://extensions" },
        new[] { "Edge", "msedge.exe", "edge://extensions" },
      }) {
        string name = browser[0], address = browser[2], program = FindProgram(browser[1]);
        if (program == null) continue;
        var button = new Button { Content = "Open " + name, Padding = new Thickness(12, 5, 12, 5), Margin = new Thickness(0, 0, 8, 6) };
        button.Click += (s, e) => {
          if (Copy(address) && Start(program, "--new-window")) setupNote.Text = "Copied: " + address;
        };
        panel.Children.Add(button);
      }
      if (panel.Children.Count == 0)
        panel.Children.Add(new TextBlock { Text = "Use Brave, Chrome or Edge, and open chrome://extensions there.", TextWrapping = TextWrapping.Wrap });
    }

    static string FindProgram(string name) {
      foreach (var root in new[] { "HKEY_CURRENT_USER", "HKEY_LOCAL_MACHINE" }) {
        var path = Microsoft.Win32.Registry.GetValue(root + @"\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + name, null, null) as string;
        if (path != null && File.Exists(path.Trim('"'))) return path.Trim('"');
      }
      return null;
    }

    bool Copy(string text) {
      try {
        Clipboard.SetText(text);
        return true;
      } catch (COMException) {
        setupNote.Text = "Another app is using the clipboard. Copy this yourself: " + text;
        return false;
      }
    }

    bool Start(string target, string arguments) {
      try {
        // The shell starts it, so it does not inherit the pipes to the helper.
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(target, arguments) { UseShellExecute = true });
        return true;
      } catch (System.ComponentModel.Win32Exception error) {
        setupNote.Text = "Could not open it. " + error.Message;
        return false;
      }
    }

    void ShowState(Args state) {
      var project = Str(state, "project");
      projectName.Text = project == null ? "No project selected" : NameOf(project);
      projectPath.Text = project ?? "Pick the folder the AI may work in.";
      projectPath.ToolTip = project;
      projectPath.Tag = project;
      var status = Str(state, "status");
      busyPort = status == "busy";
      int before = connections;
      connections = (int)state["connections"];
      if (before == 0 && connections > 0) ShowSetup(false);
      chooseProject.Content = busyPort ? "Try again" : project == null ? "Choose folder" : "Change";
      statusText.Text = status == "ready" ? (connections > 0 ? "Browser connected" : "Waiting for browser")
        : status == "setup" ? "Choose a project" : status == "busy" || status == "error" ? "Not running" : "Starting";
      statusDot.Fill = status == "ready" ? (connections > 0 ? Color("Teal") : Color("Amber")) : status == "setup" ? Color("Amber") : Color("Red");
      var error = Str(state, "error");
      if (error != null) projectPath.Text = error;
      projectPath.TextWrapping = error != null ? TextWrapping.Wrap : TextWrapping.NoWrap;
      projectPath.Foreground = error != null ? Color("Red") : Color("Muted");
      ShowSwitches((Args)state["switches"]);
    }
    static string NameOf(string path) {
      var name = Path.GetFileName(path.TrimEnd('\\'));
      return name.Length > 0 ? name : path;
    }

    void ShowSwitches(Args values) {
      Func<string, bool> on = key => values.ContainsKey(key) && (bool)values[key];
      applying = true;
      foreach (var entry in switches) entry.Value.IsChecked = on(entry.Key);
      applying = false;
      switches["anypath"].IsEnabled = on("autonomous");
      switches["anypath"].Tag = on("anypath") ? "Autonomous can read, edit and delete across drives."
        : "Off. Autonomous file tools stay in the project.";
      bool chats = on("autonomous") || on("everything");
      switches["screen"].IsEnabled = switches["control"].IsEnabled = chats;
      includeLabel.Opacity = chats ? 1 : 0.6;
      allOff.Visibility = switches.Values.Any(s => s.IsChecked == true) ? Visibility.Visible : Visibility.Hidden;
      notice.Text = !chats ? "BotSailer asks you before every action."
        : "The AI can change or delete files and run any command on this PC without asking" +
          (on("control") ? ", and use your mouse and keyboard." : ".");
      notice.Foreground = chats ? Color("Amber") : Color("Muted");
    }

    void ShowRequest(Args request) {
      requestId = (int)request["id"];
      bool waiting = requestId != 0;
      ShowLowerCard();
      timeScale.BeginAnimation(ScaleTransform.ScaleXProperty, null);
      if (!waiting) {
        View.Topmost = false;
        return;
      }
      requestTitle.Text = Str(request, "title") + "?";
      requestSource.Text = Str(request, "source");
      requestDetails.Text = Str(request, "details");
      requestDetails.ScrollToHome();
      requestWarning.Text = Str(request, "warning");
      always.Content = Str(request, "always");
      requestShown = DateTime.UtcNow;
      timeScale.BeginAnimation(ScaleTransform.ScaleXProperty,
        new DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(Convert.ToDouble(request["timeoutMs"]))));
      if (!View.IsVisible) return;
      // Come to the front without taking the keyboard from the app in use.
      if (View.WindowState == WindowState.Minimized) Native.ShowWindow(handle, 4);
      View.Topmost = true;
      if (!View.IsActive) {
        var flash = new Native.FlashInfo { hwnd = handle, flags = 3, count = 3 };
        flash.size = (uint)Marshal.SizeOf(flash);
        Native.FlashWindowEx(ref flash);
      }
    }

    Window details;
    int detailId;
    TextBox requestBox, responseBox;
    CheckBox readable;
    Args currentDetails;

    void OpenDetails(int id, string title) {
      if (details != null) details.Close();
      detailId = id;
      details = new Window {
        Owner = View, Title = title + " - BotSailer", Width = Math.Min(800, SystemParameters.WorkArea.Width),
        Height = Math.Min(700, SystemParameters.WorkArea.Height), MinWidth = 380, MinHeight = 320,
        WindowStartupLocation = WindowStartupLocation.CenterOwner, Background = View.Background,
        Foreground = Color("Text"), FontFamily = View.FontFamily, FontSize = 14
      };
      var panel = new Grid { Margin = new Thickness(18) };
      details.Content = panel;
      readable = new CheckBox { Content = "Show command and text output", Foreground = Color("Teal"),
        Margin = new Thickness(0, 0, 0, 8) };
      readable.Checked += (s, e) => RenderDetails();
      readable.Unchecked += (s, e) => RenderDetails();
      panel.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
      panel.Children.Add(readable);
      requestBox = AddSection(panel, "Request");
      responseBox = AddSection(panel, "Response");
      details.Closed += (s, e) => {
        details = null;
        detailId = 0;
        currentDetails = null;
        requestBox = responseBox = null;
        readable = null;
        App.Send(new Args { { "type", "details" }, { "id", 0 } });
      };
      details.Show();
      App.Send(new Args { { "type", "details" }, { "id", id } });
    }

    TextBox AddSection(Grid panel, string label) {
      var box = new TextBox {
        IsReadOnly = true, FontFamily = new FontFamily("Consolas"), FontSize = 13,
        Background = Color("Card"), Foreground = Color("Text"), BorderBrush = Color("Line"),
        Padding = new Thickness(10), VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, TextWrapping = TextWrapping.NoWrap
      };
      var header = new DockPanel { Margin = new Thickness(0, 8, 0, 6) };
      var copy = new Button { Content = "Copy", Style = (Style)View.FindResource(typeof(Button)), Padding = new Thickness(10, 4, 10, 4) };
      copy.Click += (s, e) => {
        try { Clipboard.SetText(box.Text); copy.Content = "Copied"; }
        catch (COMException) { copy.Content = "Try again"; }
      };
      box.TextChanged += (s, e) => copy.Content = "Copy";
      DockPanel.SetDock(copy, Dock.Right);
      header.Children.Add(copy);
      header.Children.Add(new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center, FontWeight = FontWeights.SemiBold });
      Grid.SetRow(header, panel.RowDefinitions.Count);
      panel.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
      Grid.SetRow(box, panel.RowDefinitions.Count);
      panel.RowDefinitions.Add(new RowDefinition());
      panel.Children.Add(header);
      panel.Children.Add(box);
      return box;
    }

    void ShowDetails(Args message) {
      if (details == null || detailId != (int)message["id"]) return;
      currentDetails = message;
      RenderDetails();
    }

    void RenderDetails() {
      if (currentDetails == null) return;
      bool simple = readable.IsChecked == true;
      requestBox.Text = (simple ? Str(currentDetails, "command") : null) ?? Str(currentDetails, "request");
      responseBox.Text = (simple ? Str(currentDetails, "output") : null) ?? Str(currentDetails, "response");
    }

    void ShowActivity(Args entry) {
      activityEmpty.Visibility = Visibility.Collapsed;
      int id = (int)entry["id"];
      var button = activityList.Children.OfType<Button>().FirstOrDefault(r => (int)r.Tag == id);
      var row = button == null ? null : (Grid)button.Content;
      if (row == null) {
        row = new Grid { Tag = id, Margin = new Thickness(0, 5, 6, 5) };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(46) });
        row.ColumnDefinitions.Add(new ColumnDefinition());
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var time = new TextBlock { Text = DateTime.Now.ToString("HH:mm"), Foreground = Color("Muted"), FontSize = 12 };
        var text = new StackPanel();
        text.Children.Add(new TextBlock { Text = Str(entry, "title"), TextTrimming = TextTrimming.CharacterEllipsis });
        var detail = Str(entry, "detail");
        if (!string.IsNullOrEmpty(detail))
          text.Children.Add(new TextBlock { Text = detail, ToolTip = detail, Foreground = Color("Muted"), FontSize = 12, FontFamily = new FontFamily("Consolas"), TextTrimming = TextTrimming.CharacterEllipsis });
        Grid.SetColumn(text, 1);
        var badge = new TextBlock { FontSize = 12, Margin = new Thickness(10, 0, 0, 0) };
        Grid.SetColumn(badge, 2);
        row.Children.Add(time);
        row.Children.Add(text);
        row.Children.Add(badge);
        button = new Button { Tag = id, Content = row, Padding = new Thickness(3, 0, 3, 0),
          Background = Brushes.Transparent, BorderBrush = Brushes.Transparent,
          HorizontalContentAlignment = HorizontalAlignment.Stretch, ToolTip = "View request and response" };
        string title = Str(entry, "title");
        System.Windows.Automation.AutomationProperties.SetName(button, "View request and response for " + title);
        button.Click += (s, e) => OpenDetails(id, title);
        activityList.Children.Insert(0, button);
        if (activityList.Children.Count > 100) activityList.Children.RemoveAt(100);
      }
      var state = (TextBlock)row.Children[2];
      state.Text = Str(entry, "state");
      state.Foreground = state.Text == "Done" ? Color("Teal") : state.Text == "Running" ? Color("Amber") : Color("Red");
    }
  }

  /// <summary>The folder dialog of Explorer. The one in .NET Framework is the small tree from Windows XP.</summary>
  static class FolderPicker {
    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class FileOpenDialog {}
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog {
      [PreserveSig] int Show(IntPtr owner);
      void SetFileTypes(uint count, IntPtr types);
      void SetFileTypeIndex(uint index);
      void GetFileTypeIndex(out uint index);
      void Advise(IntPtr events, out uint cookie);
      void Unadvise(uint cookie);
      void SetOptions(uint options);
      void GetOptions(out uint options);
      void SetDefaultFolder(IShellItem folder);
      void SetFolder(IShellItem folder);
      void GetFolder(out IShellItem folder);
      void GetCurrentSelection(out IShellItem item);
      void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
      void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
      void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
      void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
      void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
      void GetResult(out IShellItem item);
    }
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
      void BindToHandler(IntPtr context, ref Guid handler, ref Guid type, out IntPtr result);
      void GetParent(out IShellItem parent);
      void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid type, out IShellItem item);

    public static string Show(IntPtr owner, string current) {
      var dialog = (IFileDialog)new FileOpenDialog();
      dialog.SetOptions(0x20 | 0x40 | 0x800); // Folders only, on disk, that exist.
      dialog.SetTitle("Choose a project folder you trust");
      if (current != null && Directory.Exists(current)) {
        var type = typeof(IShellItem).GUID;
        IShellItem folder;
        SHCreateItemFromParsingName(current, IntPtr.Zero, ref type, out folder);
        dialog.SetFolder(folder);
      }
      if (dialog.Show(owner) != 0) return null;
      IShellItem chosen;
      dialog.GetResult(out chosen);
      string path;
      chosen.GetDisplayName(0x80058000, out path);
      return path;
    }
  }
}
