// Starts the native window and talks to it with one JSON object per line. The same process takes screenshots
// and controls the mouse, because Windows has no built-in command for either.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import sea from 'node:sea';

const fileName = 'BotSailerWindow.exe';

/** The single EXE carries the window program inside. Windows can only start it from a file. */
export function locateWindowProgram() {
  if (!sea.isSea()) return path.resolve(import.meta.dirname, '../build', fileName);
  const bytes = Buffer.from(sea.getRawAsset(fileName));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const folder = path.join(process.env.LOCALAPPDATA, 'BotSailer', 'Window');
  const file = path.join(folder, hash.slice(0, 16) + '.exe');
  fs.mkdirSync(folder, { recursive: true });
  const isSame = () => {
    try {
      return createHash('sha256').update(fs.readFileSync(file)).digest('hex') === hash;
    } catch {
      return false;
    }
  };
  if (!isSame()) fs.writeFileSync(file, bytes);
  // Copies from earlier versions. One that is still running cannot be deleted and stays.
  for (const name of fs.readdirSync(folder))
    if (name.endsWith('.exe') && name !== path.basename(file)) fs.rm(path.join(folder, name), () => {});
  return file;
}

/** Emits "message" for what the user does in the window, and "exit" when it closes. */
export class WindowProcess extends EventEmitter {
  #child;
  #calls = new Map();
  #lastId = 0;

  constructor({ hidden = false, program = locateWindowProgram() } = {}) {
    super();
    this.#child = spawn(program, hidden ? ['--hidden'] : [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.#child.on('error', error => this.#ended(error));
    this.#child.on('exit', () => this.#ended());
    this.#child.stdin.on('error', () => {});
    createInterface({ input: this.#child.stdout }).on('line', line => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const call = this.#calls.get(message.reply);
      if (!call) return void (message.reply || this.emit('message', message));
      this.#calls.delete(message.reply);
      if (message.error) call.reject(Error(message.error));
      else call.resolve(message.result);
    });
  }

  #ended(error) {
    if (!this.#child) return;
    this.#child = undefined;
    for (const call of this.#calls.values()) call.reject(Error('The BotSailer window was closed.'));
    this.#calls.clear();
    this.emit('exit', error);
  }

  send(message) {
    this.#child?.stdin.write(JSON.stringify(message) + '\n');
  }

  /** Run a screen command. It stops at the next step when the signal aborts. */
  call(command, args, { signal, timeoutMs = 20000 } = {}) {
    if (!this.#child) return Promise.reject(Error('The BotSailer window is not running.'));
    const id = ++this.#lastId;
    return new Promise((resolve, reject) => {
      const cancel = () => this.send({ type: 'cancel', id });
      const timer = setTimeout(() => {
        cancel();
        finish(reject)(Error('Windows did not answer in time. The app may be busy.'));
      }, timeoutMs);
      const finish = settle => value => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        this.#calls.delete(id);
        settle(value);
      };
      this.#calls.set(id, { resolve: finish(resolve), reject: finish(reject) });
      signal?.addEventListener('abort', cancel, { once: true });
      this.send({ type: 'command', id, command, budgetMs: timeoutMs - 1500, ...args });
    });
  }

  close() {
    // The window exits when its input ends.
    this.#child?.stdin.end();
  }
}
