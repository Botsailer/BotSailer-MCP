import { execFileSync } from 'node:child_process';
import { locateExecutable } from './executables.mjs';

const git = process.platform === 'win32' ? ['git.exe'] : ['git'];

// Repository settings must not start other programs.
const safe = [
  '--no-pager',
  '--literal-pathspecs',
  ...['core.fsmonitor=false', 'core.hooksPath=NUL', 'color.ui=false'].flatMap(setting => ['-c', setting]),
];

export const runGit = (cwd, args, options) =>
  execFileSync(locateExecutable(git), [...safe, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    ...options,
  });
