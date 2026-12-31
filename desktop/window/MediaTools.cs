using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using Windows.Data.Pdf;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Media.Editing;
using Windows.Media.Ocr;
using Windows.Storage;
using Windows.Storage.Streams;
using Args = System.Collections.Generic.Dictionary<string, object>;
using Point = System.Drawing.Point;
using Size = System.Drawing.Size;

namespace BotSailer {
  /// <summary>Looks at pictures, videos and PDF pages with what is part of Windows. Nothing leaves the PC here.</summary>
  class MediaTools {
    const int MaxEdge = 1568;
    volatile bool cancelled;
    DateTime deadline;

    public static bool Handles(string command) { return command == "view_media" || command == "read_image_text" || command == "annotate_image"; }
    public void Cancel() { cancelled = true; }

    public Args Run(string command, Args args) {
      cancelled = false;
      deadline = DateTime.UtcNow.AddMilliseconds(Number(args, "budgetMs", 18000));
      string file = (string)args["file"];
      if (command == "view_media") return IsVideo(file) ? ViewVideo(file, args) : ViewPicture(file, args);
      if (IsVideo(file)) throw new ToolError("Use view_media for a video.");
      return command == "read_image_text" ? ReadText(file, args) : Annotate(file, args);
    }

    static double Number(Args args, string key, double fallback) {
      object value;
      return args.TryGetValue(key, out value) && value != null ? Convert.ToDouble(value) : fallback;
    }
    static string Str(Args args, string key) {
      object value;
      return args.TryGetValue(key, out value) ? value as string : null;
    }
    static bool IsVideo(string file) {
      return new[] { ".mp4", ".mov", ".m4v", ".avi", ".wmv", ".mkv", ".webm", ".3gp" }.Contains(Path.GetExtension(file).ToLowerInvariant());
    }

    // ---- Waiting for Windows ----

    void WaitFor(IAsyncInfo work) {
      while (work.Status == AsyncStatus.Started) {
        if (cancelled || DateTime.UtcNow > deadline) {
          work.Cancel();
          throw new ToolError(cancelled ? "Stopped by the user." : "This file takes too long. Ask for less at once.");
        }
        Thread.Sleep(5);
      }
      if (work.Status == AsyncStatus.Error) throw work.ErrorCode;
    }
    T Wait<T>(IAsyncOperation<T> work) { WaitFor(work); return work.GetResults(); }

    byte[] ReadAll(IRandomAccessStream stream) {
      using (var reader = new DataReader(stream.GetInputStreamAt(0))) {
        WaitFor(reader.LoadAsync((uint)stream.Size));
        var bytes = new byte[stream.Size];
        reader.ReadBytes(bytes);
        return bytes;
      }
    }

    // ---- Opening files ----

    /// <summary>A picture, or one page of a PDF.</summary>
    Bitmap Open(string file, Args args, out string what) {
      if (Path.GetExtension(file).ToLowerInvariant() == ".pdf") return OpenPage(file, (int)Number(args, "page", 1), out what);
      try {
        // Windows also opens formats here that System.Drawing cannot, such as WebP.
        using (var input = File.OpenRead(file))
        using (var copy = new MemoryStream()) {
          var frame = System.Windows.Media.Imaging.BitmapFrame.Create(
            input, System.Windows.Media.Imaging.BitmapCreateOptions.None, System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
          var encoder = new System.Windows.Media.Imaging.PngBitmapEncoder();
          encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(frame));
          encoder.Save(copy);
          var bitmap = Flatten(copy);
          Turn(bitmap, frame.Metadata as System.Windows.Media.Imaging.BitmapMetadata);
          what = "Picture, " + bitmap.Width + " x " + bitmap.Height + " pixels.";
          return bitmap;
        }
      } catch (Exception error) {
        if (error is NotSupportedException || error is FileFormatException || error is ArgumentException)
          throw new ToolError("Windows cannot open this file as a picture. It takes PNG, JPEG, GIF, BMP, TIFF, usually WebP, and PDF pages.");
        throw;
      }
    }

    /// <summary>On white, so transparent parts do not turn black.</summary>
    static Bitmap Flatten(Stream source) {
      using (var original = new Bitmap(source)) {
        var bitmap = new Bitmap(original.Width, original.Height, PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(bitmap)) {
          graphics.Clear(Color.White);
          graphics.DrawImage(original, new Rectangle(Point.Empty, bitmap.Size));
        }
        return bitmap;
      }
    }

    /// <summary>Phones save photos sideways with a note on how to turn them.</summary>
    static void Turn(Bitmap bitmap, System.Windows.Media.Imaging.BitmapMetadata metadata) {
      object orientation = null;
      try {
        if (metadata != null) orientation = metadata.GetQuery("/app1/ifd/{ushort=274}");
      } catch (Exception) {
        // Not every format has one.
      }
      if (!(orientation is ushort)) return;
      switch ((ushort)orientation) {
        case 3: bitmap.RotateFlip(RotateFlipType.Rotate180FlipNone); break;
        case 6: bitmap.RotateFlip(RotateFlipType.Rotate90FlipNone); break;
        case 8: bitmap.RotateFlip(RotateFlipType.Rotate270FlipNone); break;
      }
    }

    Bitmap OpenPage(string file, int number, out string what) {
      PdfDocument document;
      try {
        document = Wait(PdfDocument.LoadFromFileAsync(Wait(StorageFile.GetFileFromPathAsync(file))));
      } catch (ToolError) {
        throw;
      } catch (Exception) {
        throw new ToolError("Windows cannot open this PDF. It may be damaged or need a password.");
      }
      if (number < 1 || number > document.PageCount) throw new ToolError("This PDF has " + document.PageCount + " pages.");
      using (var page = document.GetPage((uint)number - 1))
      using (var stream = new InMemoryRandomAccessStream()) {
        double scale = 2200 / Math.Max(page.Size.Width, page.Size.Height);
        WaitFor(page.RenderToStreamAsync(stream, new PdfPageRenderOptions { DestinationWidth = (uint)Math.Max(1, page.Size.Width * scale) }));
        using (var copy = new MemoryStream(ReadAll(stream))) {
          var bitmap = Flatten(copy);
          what = "Page " + number + " of " + document.PageCount + ", " + bitmap.Width + " x " + bitmap.Height + " pixels.";
          return bitmap;
        }
      }
    }

    static Args Reply(string text, Bitmap picture) {
      double scale = Math.Min(1, (double)MaxEdge / Math.Max(picture.Width, picture.Height));
      var size = new Size(Math.Max(1, (int)Math.Round(picture.Width * scale)), Math.Max(1, (int)Math.Round(picture.Height * scale)));
      if (scale < 1) text += " Shown at " + size.Width + " x " + size.Height + ", so multiply positions in it by " + (1 / scale).ToString("0.###") + ".";
      return new Args { { "text", text }, { "image", Convert.ToBase64String(ScreenTools.Encode(picture, size)) } };
    }

    // ---- Tools ----

    Args ViewPicture(string file, Args args) {
      string what;
      using (var picture = Open(file, args, out what)) {
        object value;
        var zoom = args.TryGetValue("zoom", out value) ? value as Args : null;
        if (zoom == null) return Reply(what, picture);
        var area = new Rectangle((int)Number(zoom, "x", 0), (int)Number(zoom, "y", 0), (int)Number(zoom, "width", 0), (int)Number(zoom, "height", 0));
        area.Intersect(new Rectangle(Point.Empty, picture.Size));
        if (area.Width < 1 || area.Height < 1) throw new ToolError("That part is outside the picture. " + what);
        using (var part = picture.Clone(area, PixelFormat.Format24bppRgb))
          return Reply(what + " This is the part of " + area.Width + " x " + area.Height + " at " + area.X + "," + area.Y + ".", part);
      }
    }

    Args ViewVideo(string file, Args args) {
      MediaClip clip;
      try {
        clip = Wait(MediaClip.CreateFromFileAsync(Wait(StorageFile.GetFileFromPathAsync(file))));
      } catch (ToolError) {
        throw;
      } catch (Exception) {
        throw new ToolError("Windows cannot play this video. MP4 with H.264 works on every PC. Others can be converted with run_python and the package imageio-ffmpeg.");
      }
      var video = clip.GetVideoEncodingProperties();
      double length = clip.OriginalDuration.TotalSeconds;
      double from = Math.Max(0, Number(args, "from", 0)), to = Math.Min(length, Number(args, "to", length));
      if (from >= to) throw new ToolError("The video is " + length.ToString("0.0") + " seconds long.");
      int count = (int)Number(args, "frames", 9);
      var composition = new MediaComposition();
      composition.Clips.Add(clip);
      int columns = (int)Math.Ceiling(Math.Sqrt(count * (video.Height > video.Width ? 1.8 : 1.0)));
      columns = Math.Min(columns, count);
      int rows = (count + columns - 1) / columns;
      double ratio = video.Height == 0 ? 0.5625 : (double)video.Height / video.Width;
      int width = (int)Math.Min(MaxEdge / columns, MaxEdge / rows / ratio), height = Math.Max(1, (int)(width * ratio));
      using (var sheet = new Bitmap(width * columns, height * rows, PixelFormat.Format24bppRgb))
      using (var graphics = Graphics.FromImage(sheet))
      using (var font = new Font("Segoe UI", Math.Max(9, width / 28f), FontStyle.Bold, GraphicsUnit.Pixel)) {
        graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
        var times = new List<string>();
        for (int i = 0; i < count; i++) {
          // Spread evenly, and stay just before the end, where some videos have no frame.
          double at = Math.Min(count == 1 ? from : from + (to - from) * i / (count - 1), Math.Max(0, length - 0.1));
          var thumbnail = Wait(composition.GetThumbnailAsync(TimeSpan.FromSeconds(at), width, 0, VideoFramePrecision.NearestFrame));
          int x = i % columns * width, y = i / columns * height;
          using (var bytes = new MemoryStream(ReadAll(thumbnail)))
          using (var frame = new Bitmap(bytes)) graphics.DrawImage(frame, new Rectangle(x, y, width, height));
          string time = ((int)at / 60) + ":" + (at % 60).ToString("00.0", System.Globalization.CultureInfo.InvariantCulture);
          var label = graphics.MeasureString(time, font);
          using (var back = new SolidBrush(Color.FromArgb(170, 0, 0, 0))) graphics.FillRectangle(back, x, y, label.Width, label.Height);
          graphics.DrawString(time, font, Brushes.White, x, y);
          times.Add(time);
        }
        return Reply(
          "Video, " + length.ToString("0.0") + " seconds, " + video.Width + " x " + video.Height + ". " + count +
          " frames from left to right, top to bottom, at " + string.Join(", ", times) + ". The sound is not included.", sheet);
      }
    }

    Args ReadText(string file, Args args) {
      string tag = Str(args, "language");
      var installed = OcrEngine.AvailableRecognizerLanguages.Select(l => l.LanguageTag).ToList();
      OcrEngine engine;
      try {
        engine = tag == null ? OcrEngine.TryCreateFromUserProfileLanguages() : OcrEngine.TryCreateFromLanguage(new Language(tag));
      } catch (ArgumentException) {
        throw new ToolError("\"" + tag + "\" is not a language tag such as en or de-DE.");
      }
      if (engine == null)
        throw new ToolError(
          "Windows has no text recognition for this language. Installed: " + (installed.Count == 0 ? "none" : string.Join(", ", installed)) +
          ". The user can add a language in Windows Settings under Time & language.");
      string what;
      using (var picture = Open(file, args, out what)) {
        // Small print is read far better when enlarged.
        double scale = Math.Min(Math.Max(1, 2400.0 / Math.Max(picture.Width, picture.Height)), 3);
        scale = Math.Min(scale, (double)OcrEngine.MaxImageDimension / Math.Max(picture.Width, picture.Height));
        OcrResult result;
        using (var large = new Bitmap(picture, new Size(Math.Max(1, (int)(picture.Width * scale)), Math.Max(1, (int)(picture.Height * scale)))))
        using (var png = new MemoryStream())
        using (var stream = new InMemoryRandomAccessStream()) {
          large.Save(png, ImageFormat.Png);
          using (var writer = new DataWriter(stream.GetOutputStreamAt(0))) {
            writer.WriteBytes(png.ToArray());
            WaitFor(writer.StoreAsync());
            WaitFor(writer.FlushAsync());
          }
          var decoder = Wait(Windows.Graphics.Imaging.BitmapDecoder.CreateAsync(stream));
          using (var pixels = Wait(decoder.GetSoftwareBitmapAsync(
            Windows.Graphics.Imaging.BitmapPixelFormat.Bgra8, Windows.Graphics.Imaging.BitmapAlphaMode.Premultiplied)))
            result = Wait(engine.RecognizeAsync(pixels));
        }
        string text = Arrange(result.Lines.SelectMany(line => line.Words).ToList());
        return new Args {
          { "text", what + (text.Length == 0
            ? " No text was recognized."
            : " Text read with " + engine.RecognizerLanguage.LanguageTag + ". Check names and numbers, because characters can be wrong and words missing. A tab separates columns.\n\n" + text) },
        };
      }
    }

    /// <summary>Windows returns the columns of a table one after the other. Put what stands side by side on one line.</summary>
    static string Arrange(List<OcrWord> words) {
      var rows = new List<List<OcrWord>>();
      foreach (var word in words.OrderBy(w => w.BoundingRect.Y + w.BoundingRect.Height / 2)) {
        double middle = word.BoundingRect.Y + word.BoundingRect.Height / 2;
        var row = rows.LastOrDefault();
        if (row != null) {
          double center = row.Average(w => w.BoundingRect.Y + w.BoundingRect.Height / 2);
          if (Math.Abs(middle - center) > 0.5 * Math.Max(word.BoundingRect.Height, row.Average(w => w.BoundingRect.Height))) row = null;
        }
        if (row == null) rows.Add(row = new List<OcrWord>());
        row.Add(word);
      }
      var text = new StringBuilder();
      foreach (var row in rows) {
        double end = double.NaN, height = row.Average(w => w.BoundingRect.Height);
        foreach (var word in row.OrderBy(w => w.BoundingRect.X)) {
          if (!double.IsNaN(end)) text.Append(word.BoundingRect.X - end > height * 1.4 ? '\t' : ' ');
          text.Append(word.Text);
          end = word.BoundingRect.X + word.BoundingRect.Width;
        }
        text.Append('\n');
      }
      return text.ToString().TrimEnd();
    }

    Args Annotate(string file, Args args) {
      string what;
      using (var picture = Open(file, args, out what)) {
        float unit = Math.Max(picture.Width, picture.Height) / 400f;
        using (var graphics = Graphics.FromImage(picture)) {
          graphics.SmoothingMode = SmoothingMode.AntiAlias;
          graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
          int number = 0;
          foreach (Args mark in (IEnumerable)args["marks"]) {
            number++;
            Color color;
            try {
              color = ColorTranslator.FromHtml(Str(mark, "color") ?? "#e11d48");
            } catch (Exception) {
              throw new ToolError("Mark " + number + " has an unknown color. Use a name or #rrggbb.");
            }
            float x = (float)Number(mark, "x", 0), y = (float)Number(mark, "y", 0);
            float toX = (float)Number(mark, "to_x", x), toY = (float)Number(mark, "to_y", y);
            var area = RectangleF.FromLTRB(Math.Min(x, toX), Math.Min(y, toY), Math.Max(x, toX), Math.Max(y, toY));
            float thickness = (float)Number(mark, "size", Math.Max(2, unit));
            using (var pen = new Pen(color, thickness) { LineJoin = LineJoin.Round })
              switch (Str(mark, "type")) {
                case "box": graphics.DrawRectangle(pen, area.X, area.Y, area.Width, area.Height); break;
                case "ellipse": graphics.DrawEllipse(pen, area); break;
                case "line": graphics.DrawLine(pen, x, y, toX, toY); break;
                case "arrow":
                  using (var head = new AdjustableArrowCap(4, 5)) {
                    pen.CustomEndCap = head;
                    graphics.DrawLine(pen, x, y, toX, toY);
                  }
                  break;
                case "highlight":
                  using (var brush = new SolidBrush(Color.FromArgb(90, color))) graphics.FillRectangle(brush, area);
                  break;
                case "cover":
                  using (var brush = new SolidBrush(color)) graphics.FillRectangle(brush, area);
                  break;
              }
            string text = Str(mark, "text");
            if (string.IsNullOrEmpty(text)) continue;
            bool own = Str(mark, "type") == "text";
            using (var font = new Font("Segoe UI", own ? (float)Number(mark, "size", Math.Max(12, unit * 7)) : Math.Max(12, unit * 6), FontStyle.Bold, GraphicsUnit.Pixel)) {
              var size = graphics.MeasureString(text, font);
              // A label sits above its shape. An arrow gets it where it starts.
              bool atStart = Str(mark, "type") == "arrow" || Str(mark, "type") == "line";
              float left = own || atStart ? x : area.X, top = own ? y : atStart ? (toY >= y ? y - size.Height : y) : area.Y - size.Height - thickness / 2;
              left = Math.Max(0, Math.Min(left, picture.Width - size.Width));
              top = Math.Max(0, Math.Min(top, picture.Height - size.Height));
              using (var back = new SolidBrush(color)) graphics.FillRectangle(back, left, top, size.Width, size.Height);
              using (var front = new SolidBrush(color.GetBrightness() > 0.6 ? Color.Black : Color.White)) graphics.DrawString(text, font, front, left, top);
            }
          }
        }
        var reply = Reply(what, picture);
        using (var output = new MemoryStream()) {
          if ((bool)args["jpeg"]) {
            var bytes = ScreenTools.Encode(picture, picture.Size);
            output.Write(bytes, 0, bytes.Length);
          } else picture.Save(output, ImageFormat.Png);
          reply["saved"] = Convert.ToBase64String(output.ToArray());
        }
        return reply;
      }
    }
  }
}
