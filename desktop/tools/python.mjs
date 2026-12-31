// Runs Python with the user's own installation. Added packages go into a separate environment of BotSailer.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sea from 'node:sea';
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import { launch, resolveDirectory } from './command-runner.mjs';

export const runnerAsset = 'python-runner.py';

export const pythonTools = {
  run_python: [
    'Run Python on this PC for data analysis, calculations, charts and making real files (xlsx, docx, pdf, pptx, zip). Returns everything printed, the value of the last line, open matplotlib charts as pictures, and the files written. Starts in the project folder, so save results with a relative path. Each call starts fresh, so keep data in files. For a PDF, call the built-in html_to_pdf(html, "report.pdf"). Long scripts return a job_id for command_status and cancel_command.',
    {
      code: z.string().min(1).max(100000).describe('Python 3 script.'),
      packages: z
        .array(z.string().regex(/^[A-Za-z0-9][\w.-]*(\[[\w,.-]+\])?([<>=!~]=?[\w.*]+)?$/, 'Use names from PyPI.'))
        .max(20)
        .optional()
        .describe(
          'PyPI names to install if missing, such as "pandas", "matplotlib", "openpyxl", "python-docx" or "python-pptx".',
        ),
      path: z.string().min(1).max(512).optional().describe('Start folder inside the project. Default is its root.'),
      timeout_minutes: z.number().min(1).max(240).optional().describe('Default 10.'),
    },
  ],
};

let known;
function locatePython() {
  if (known && fs.existsSync(known[0])) return known;
  const folders = (process.env.PATH ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir));
  // A Python installed while BotSailer is open is not on its PATH yet.
  const installed = path.join(process.env.LOCALAPPDATA ?? '', 'Programs/Python');
  const versions = fs.existsSync(installed)
    ? fs
        .readdirSync(installed)
        .filter(name => /^Python3\d+$/.test(name))
        .sort((a, b) => b.slice(6) - a.slice(6))
    : [];
  // Without Python, Windows still has a python.exe here that only opens the Store.
  const isAlias = dir => /\\Microsoft\\WindowsApps\\?$/i.test(dir);
  const candidates = [
    ...folders.filter(dir => !isAlias(dir)).map(dir => [path.join(dir, 'python.exe')]),
    ...versions.map(name => [path.join(installed, name, 'python.exe')]),
    ...folders.filter(dir => !isAlias(dir)).map(dir => [path.join(dir, 'py.exe'), '-3']),
    ...folders.filter(isAlias).map(dir => [path.join(dir, 'python.exe')]),
  ];
  for (const [file, ...args] of candidates) {
    if (!isAlias(path.dirname(file)) && !fs.existsSync(file)) continue;
    const { stdout } = spawnSync(file, [...args, '-c', 'import sys; print(sys.version_info >= (3, 9))'], {
      windowsHide: true,
      timeout: 5000,
      encoding: 'utf8',
    });
    if (stdout?.trim() === 'True') return (known = [file, ...args]);
  }
  throw Error(
    'Python 3.9 or newer is not installed on this PC. Ask the user, then install it with run_terminal: ' +
      'winget install --id Python.Python.3.13 --scope user --silent --accept-source-agreements --accept-package-agreements. ' +
      'After that call run_python again.',
  );
}

const readRunner = () =>
  sea.isSea()
    ? Buffer.from(sea.getRawAsset(runnerAsset))
    : fs.readFileSync(path.join(import.meta.dirname, runnerAsset));

export function startPython(job, project, args, waitMs) {
  const cwd = resolveDirectory(project, args.path);
  const [python, ...options] = locatePython();
  const folder = path.join(os.tmpdir(), 'botsailer-python-' + randomUUID());
  fs.mkdirSync(folder);
  const runner = path.join(folder, 'runner.py');
  const details = path.join(folder, 'job.json');
  fs.writeFileSync(runner, readRunner());
  fs.writeFileSync(
    details,
    JSON.stringify({
      code: args.code,
      packages: args.packages ?? [],
      project: project.root,
      environment: path.join(process.env.LOCALAPPDATA, 'BotSailer', 'Python'),
    }),
  );
  job.command = args.code;
  const result = launch(
    job,
    python,
    [...options, runner, details],
    { cwd, env: { PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' } },
    { waitMs, minutes: args.timeout_minutes, label: 'Python' },
  );
  job.child.on('close', () => {
    try {
      job.images = fs
        .readdirSync(folder)
        .filter(name => /^chart-\d\.png$/.test(name))
        .sort()
        .map(name => ({ data: fs.readFileSync(path.join(folder, name)).toString('base64'), mimeType: 'image/png' }));
    } catch {
      // The text of the result still arrives.
    }
    fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }, () => {});
  });
  return result;
}
