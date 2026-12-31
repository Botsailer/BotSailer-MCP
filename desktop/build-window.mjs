// Compiles the native window with the C# compiler that is part of Windows, so building needs no extra download.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const source = resolve(import.meta.dirname, 'window');
const icons = resolve(import.meta.dirname, '../chrome-extension/public');

/** An .ico file is a short list of sizes followed by the PNG files themselves. */
export function writeIcon(target) {
  const images = [16, 34, 128].map(size => ({ size, png: readFileSync(join(icons, `icon-${size}.png`)) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size, at);
    header.writeUInt8(size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  writeFileSync(target, Buffer.concat([header, ...images.map(image => image.png)]));
}

export function buildWindow(folder = resolve(import.meta.dirname, '../build')) {
  if (process.platform !== 'win32') throw Error('Build the window on Windows.');
  const framework = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319');
  const metadata = join(process.env.SystemRoot, 'System32/WinMetadata');
  const output = join(folder, 'BotSailerWindow.exe');
  const icon = join(folder, 'BotSailer.ico');
  mkdirSync(folder, { recursive: true });
  writeIcon(icon);
  execFileSync(
    join(framework, 'csc.exe'),
    [
      '/nologo',
      '/utf8output',
      '/optimize+',
      '/target:winexe',
      '/platform:x64',
      '/warnaserror',
      '/out:' + output,
      '/win32icon:' + icon,
      '/win32manifest:' + join(source, 'app.manifest'),
      '/resource:' + join(source, 'Window.xaml') + ',Window.xaml',
      '/resource:' + join(icons, 'icon-128.png') + ',icon.png',
      '/lib:' + framework + ',' + join(framework, 'WPF') + ',' + metadata,
      ...[
        'PresentationCore',
        'PresentationFramework',
        'WindowsBase',
        'System.Xaml',
        'System.Drawing',
        'System.Windows.Forms',
        'System.Web.Extensions',
        'UIAutomationClient',
        'UIAutomationTypes',
        'System.Runtime',
        'System.Runtime.InteropServices.WindowsRuntime',
        'System.Runtime.WindowsRuntime',
      ].map(name => '/reference:' + name + '.dll'),
      // Text recognition, video frames and PDF pages come from Windows itself.
      ...['Data', 'Foundation', 'Globalization', 'Graphics', 'Media', 'Storage'].map(
        name => '/reference:Windows.' + name + '.winmd',
      ),
      ...['App.cs', 'Native.cs', 'ScreenTools.cs', 'MediaTools.cs'].map(name => join(source, name)),
    ],
    { stdio: 'inherit' },
  );
  return output;
}

if (process.argv[1] === import.meta.filename) console.log(buildWindow());
