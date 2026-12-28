import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';

export const terminalTools = {
  run_terminal: [
    'Run any terminal command on this PC in PowerShell, CMD or Git Bash. Use it for git, python, curl.exe, installers or any other program. No keyboard input is possible, so pass flags such as --yes. Long commands return a job_id for command_status and cancel_command. One command runs at a time, so cancel a stuck one first.',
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
    // bin/bash.exe starts the real shell. Its ID is needed to find programs started with &.
    return { file, args: ['-c', 'read -r REPLY </proc/$$/winpid; echo "$REPLY"; ' + command], printsShellId: true };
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

const system32 = file => path.join(process.env.SystemRoot, 'System32', file);

const listProcesses = () =>
  new Promise((resolve, reject) => {
    const script =
      'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate | Where-Object CreationDate | ' +
      "ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, " +
      '([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.Name }';
    execFile(
      system32('WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 8000, maxBuffer: 4 << 20 },
      (error, output) => {
        if (error) return reject(error);
        const rows = [...output.matchAll(/^(\d+) (\d+) (\d+) (.+?)\r?$/gm)];
        resolve(
          rows.map(([, pid, parent, created, name]) => ({ pid: +pid, parent: +parent, created: +created, name })),
        );
      },
    );
  });

// Windows keeps the parent ID after the parent has exited, but reuses IDs. A real child was created
// while its parent was running, so compare the times before trusting an ID.
async function findPrograms(job) {
  const all = await listProcesses();
  const slack = 1000;
  const shellEnd = job.exitedAt ?? Infinity;
  const root = all.find(item => item.pid === job.child.pid && !job.exitedAt);
  const own = new Set(root ? [root] : []);
  const parents = [job.child.pid, job.shellId]
    .filter(Boolean)
    .map(pid => ({ pid, created: job.startedAt, until: shellEnd }));
  for (const parent of parents) {
    for (const item of all) {
      if (item.parent !== parent.pid || own.has(item)) continue;
      if (item.created < parent.created - slack || item.created > parent.until + slack) continue;
      own.add(item);
      parents.push({ ...item, until: Infinity });
    }
  }
  const visible = item => item.name.toLowerCase() !== 'conhost.exe';
  // CMD can lose the link between the command and its program. Report these, but never stop them on a guess.
  const alive = new Set(all.map(item => item.pid));
  const possible = all.filter(
    item =>
      !own.has(item) &&
      !alive.has(item.parent) &&
      item.created >= job.startedAt - slack &&
      item.created <= shellEnd + slack,
  );
  return { own: [...own].filter(visible), possible: possible.filter(visible) };
}

const describePrograms = items => items.map(item => item.name + ' (PID ' + item.pid + ')').join(', ');

function isAlive({ pid }) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// For closing the helper, which cannot wait.
export function terminateCommand(job) {
  if (!job?.child?.pid || job.finished) return;
  spawnSync(system32('taskkill.exe'), ['/PID', String(job.child.pid), '/T', '/F'], {
    windowsHide: true,
    timeout: 5000,
  });
}

// Stops the command and every program it started, even after the command itself has exited.
export async function stopCommand(job) {
  if (!job.child?.pid) return { text: 'Already ended.', failed: true };
  const { own, possible } = await findPrograms(job).catch(() => ({ own: [], possible: [] }));
  const running = !job.finished;
  const ids = new Set(own.map(item => item.pid));
  if (!job.exitedAt) ids.add(job.child.pid);
  if (ids.size) {
    const args = [...ids].flatMap(pid => ['/PID', String(pid)]);
    await new Promise(resolve =>
      execFile(system32('taskkill.exe'), [...args, '/T', '/F'], { windowsHide: true, timeout: 5000 }, resolve),
    );
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && (!job.finished || own.some(isAlive))) await delay(50);
  const left = own.filter(isAlive);
  // A program that Windows protects must not block every later command.
  if (!job.finished) job.finish('Windows would not stop this command.');
  if (left.length)
    return {
      text:
        'Windows refused to stop ' +
        describePrograms(left) +
        '. It may be running as administrator. Close it in Task Manager. New commands can run.',
      failed: true,
    };
  if (own.length || running) return { text: own.length ? 'Stopped ' + describePrograms(own) + '.' : 'Stopped.' };
  if (job.pipesOpen && possible.length)
    return {
      text:
        'Could not tell for certain which program this command left running. Started at the same time: ' +
        describePrograms(possible) +
        '. Check with run_terminal, then use taskkill /PID <id> /T /F. New commands can run.',
      failed: true,
    };
  return { text: 'Already ended.', failed: true };
}

export function formatCommandStatus(job) {
  let status = job.finished ? job.status : 'Running. Call command_status with job_id ' + job.id;
  if (job.finished && job.pipesOpen)
    status +=
      '\nLeft running in the background: ' +
      (job.leftBehind || 'a program that could not be identified') +
      '. New commands can run. To stop it, call cancel_command with job_id ' +
      job.id;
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
  const { file, args: shellArgs, printsShellId, ...options } = resolveTerminalCommand(args.command, args.shell);
  job.command = args.command;
  job.printsShellId = printsShellId;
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
  job.command = command;
  return launch(job, file, args, { cwd, env: { CI: 'true' } }, { label: command });
}

async function launch(job, file, args, options, { waitMs = 3500, minutes = 10, label = 'Terminal command' }) {
  const startedAt = Date.now();
  const child = spawn(file, args, {
    ...options,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', ...options.env },
  });
  Object.assign(job, { id: randomUUID(), child, startedAt, output: '', finished: false, pipesOpen: true });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    let firstLine = stream === child.stdout && job.printsShellId ? '' : undefined;
    stream.on('data', chunk => {
      if (firstLine !== undefined) {
        firstLine += chunk;
        if (!firstLine.includes('\n')) return;
        const id = /^(\d+)\r?\n/.exec(firstLine);
        if (id) job.shellId = +id[1];
        chunk = firstLine.slice(id?.[0].length ?? 0);
        firstLine = undefined;
      }
      job.output += chunk;
      if (job.output.length > 16000) {
        job.truncated = true;
        job.output = job.output.slice(-16000);
      }
    });
  }
  const timeout = setTimeout(() => {
    job.status = 'Stopped after ' + minutes + ' minutes.';
    void stopCommand(job);
  }, minutes * 60000);
  await new Promise(resolve => {
    // Avoid exceeding the extension's 30-second tool request deadline.
    const early = setTimeout(resolve, waitMs);
    job.finish = (problem, code) => {
      if (job.finished) return;
      clearTimeout(timeout);
      job.finished = true;
      job.status ??= problem;
      job.failed = !!job.status || code !== 0;
      job.status ??= 'Exit code ' + code;
      console.log(label, job.status);
    };
    const done = () => {
      clearTimeout(early);
      resolve();
    };
    child.on('error', error => {
      job.status = error.message;
    });
    child.on('exit', code => {
      job.exitedAt = Date.now();
      // "close" waits for every program that inherited the output, such as a server started in the background.
      // The command itself is over, so do not let that program block the next command.
      setTimeout(async () => {
        if (!job.pipesOpen) return;
        job.finish(undefined, code);
        const { own, possible } = await findPrograms(job).catch(() => ({ own: [], possible: [] }));
        job.leftBehind =
          describePrograms(own) || (possible.length && 'possibly ' + describePrograms(possible)) || undefined;
        done();
      }, 1000);
    });
    child.on('close', code => {
      job.pipesOpen = false;
      job.finish(undefined, code);
      done();
    });
  });
  return formatCommandStatus(job);
}
