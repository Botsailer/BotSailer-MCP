import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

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

export async function startProjectCommand(job, project, { command, path: directory }) {
  const cwd = project.resolveProjectPath(directory);
  if (!fs.statSync(cwd).isDirectory()) throw Error('Choose a project directory.');
  // npm walks up to the nearest package. Require an explicit package in the selected directory.
  if (command.startsWith('npm ')) {
    const manifest = project.resolveProjectPath(path.join(directory ?? '.', 'package.json'));
    if (!fs.lstatSync(manifest).isFile()) throw Error('Expected package.json in the selected directory.');
  }
  const [file, ...args] = resolveProjectCommand(command);
  const child = spawn(file, args, {
    shell: false,
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', CI: 'true' },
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
    job.status = 'Stopped after 10 minutes.';
    terminateCommand(job);
  }, 600000);
  await new Promise(resolve => {
    // Avoid exceeding the extension's 30-second tool request deadline.
    const early = setTimeout(resolve, 3500);
    child.on('error', error => {
      job.status = error.message;
    });
    child.on('close', code => {
      clearTimeout(timeout);
      clearTimeout(early);
      job.finished = true;
      job.failed = !!job.status || code !== 0;
      job.status ??= 'Exit code ' + code;
      console.log(command, job.status);
      resolve();
    });
  });
  return formatCommandStatus(job);
}
