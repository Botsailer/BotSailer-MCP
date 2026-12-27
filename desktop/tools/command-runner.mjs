import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';

export const terminalTools = {
  run_terminal: [
    'Run any terminal command on this PC in PowerShell, CMD or Git Bash. Use it for git, python, curl.exe, installers or any other program. No keyboard input is possible, so pass flags such as --yes. Long commands return a job_id for command_status and cancel_command.',
    {
      command: z.string().min(1).max(8000).describe('Command line or multi-line script for the chosen shell.'),
      shell: z.enum(['powershell', 'cmd', 'bash']).optional().describe('Default powershell (Windows PowerShell 5.1).'),
      path: z.string().min(1).max(512).optional().describe('Start folder inside the project. Default is its root.'),
      timeout_minutes: z.number().min(1).max(240).optional().describe('Default 10. Raise it for servers.'),
    },
  ],
};

// Resolve installed tools ahead of the project. Do not search the working directory,
// parse user-provided arguments, or rely on .cmd/.ps1 wrappers.
function locateExecutable(names) {
  const dirs = (process.env.PATH ?? '')
    .split(path.delimiter)
    .map(dir => dir.replace(/^"|"$/g, ''))
    .filter(dir => path.isAbsolute(dir));
  for (const dir of dirs) {
    for (const name of names) {
      const file = path.join(dir, name);
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  throw Error('Could not find ' + names[0] + ' on PATH.');
}

function resolveProjectCommand(command) {
  if (command.startsWith('bun '))
    return [locateExecutable(['bun.exe', 'node_modules/bun/bin/bun.exe']), ...command.split(' ').slice(1)];
  const args = command.split(' ').slice(1);
  if (!command.startsWith('npm ')) throw Error('Unsupported project command.');
  return [locateExecutable(['node.exe']), locateExecutable(['node_modules/npm/bin/npm-cli.js']), ...args];
}

function resolveTerminalCommand(command, shell = 'powershell') {
  const system = path.join(process.env.SystemRoot, 'System32');
  if (shell === 'cmd') {
    if (/[\r\n]/.test(command)) throw Error('CMD takes one line. Join commands with && or use powershell.');
    // CMD reads the code page when it starts, so switch to UTF-8 and run the command in an inner CMD.
    // Delayed expansion inserts it after parsing. The outer CMD never interprets its quotes or operators.
    return {
      file: path.join(system, 'cmd.exe'),
      args: ['/d', '/v:on', '/s', '/c', '"chcp 65001>nul & cmd.exe /d /s /c "!BOTSAILER_SCRIPT!""'],
      windowsVerbatimArguments: true,
      env: { BOTSAILER_SCRIPT: command },
    };
  }
  if (shell === 'bash') {
    // Git may put only its cmd folder on PATH. System32\bash.exe is WSL, not Git Bash.
    const git = locateExecutable(['git.exe']);
    const file = [path.join(git, '../../bin/bash.exe'), path.join(git, '../../../bin/bash.exe')].find(candidate =>
      fs.existsSync(candidate),
    );
    if (!file) throw Error('Git Bash is not installed.');
    return { file, args: ['-c', command] };
  }
  // An environment variable avoids a second round of quoting. -EncodedCommand would return errors as XML.
  // The last statement decides the exit code.
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new($false)',
    command,
    'if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }',
  ].join('\n');
  const start =
    '$private:s = [scriptblock]::Create($env:BOTSAILER_SCRIPT); Remove-Item Env:BOTSAILER_SCRIPT; . $private:s';
  return {
    file: path.join(system, 'WindowsPowerShell/v1.0/powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', start],
    env: { BOTSAILER_SCRIPT: script },
  };
}

export function terminateCommand(job) {
  if (!job?.child?.pid || job.finished) return;
  const killer = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe');
  spawnSync(killer, ['/PID', String(job.child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
}

export function formatCommandStatus(job) {
  const status = job.finished ? job.status : 'Running. Call command_status with job_id ' + job.id;
  return (
    status + '\n' + (job.truncated ? '[Showing last 16000 characters]\n' : '') + stripVTControlCharacters(job.output)
  );
}

function resolveDirectory(project, directory) {
  const cwd = project.resolveProjectPath(directory);
  if (!fs.statSync(cwd).isDirectory()) throw Error('Choose a project directory.');
  return cwd;
}

export function startTerminalCommand(job, project, args, waitMs) {
  const cwd = resolveDirectory(project, args.path);
  const { file, args: shellArgs, ...options } = resolveTerminalCommand(args.command, args.shell);
  return launch(job, file, shellArgs, { ...options, cwd }, { waitMs, minutes: args.timeout_minutes });
}

export function startProjectCommand(job, project, { command, path: directory }) {
  const cwd = resolveDirectory(project, directory);
  // npm walks up to the nearest package. Require an explicit package in the selected directory.
  if (command.startsWith('npm ')) {
    const manifest = project.resolveProjectPath(path.join(directory ?? '.', 'package.json'));
    if (!fs.lstatSync(manifest).isFile()) throw Error('Expected package.json in the selected directory.');
  }
  const [file, ...args] = resolveProjectCommand(command);
  return launch(job, file, args, { cwd, env: { CI: 'true' } }, { label: command });
}

async function launch(job, file, args, options, { waitMs = 3500, minutes = 10, label = 'Terminal command' }) {
  const child = spawn(file, args, {
    ...options,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', ...options.env },
  });
  Object.assign(job, { id: randomUUID(), child, output: '', finished: false });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      job.output += chunk;
      if (job.output.length > 16000) {
        job.truncated = true;
        job.output = job.output.slice(-16000);
      }
    });
  }
  const timeout = setTimeout(() => {
    job.status = 'Stopped after ' + minutes + ' minutes.';
    terminateCommand(job);
  }, minutes * 60000);
  await new Promise(resolve => {
    // Avoid exceeding the extension's 30-second tool request deadline.
    const early = setTimeout(resolve, waitMs);
    child.on('error', error => {
      job.status = error.message;
    });
    child.on('close', code => {
      clearTimeout(timeout);
      clearTimeout(early);
      job.finished = true;
      job.failed = !!job.status || code !== 0;
      job.status ??= 'Exit code ' + code;
      console.log(label, job.status);
      resolve();
    });
  });
  return formatCommandStatus(job);
}
