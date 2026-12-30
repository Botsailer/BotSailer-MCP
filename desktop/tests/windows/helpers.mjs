import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** Start a PowerShell script and wait for its first line. It ends with the test. */
export async function startScript(t, name, args) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, name), ...args],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  const ended = once(child, 'exit').then(() => [undefined]);
  const nextLine = async () => {
    const [line] = await Promise.race([once(lines, 'line'), ended]);
    if (line === undefined) throw Error(name + ' ended early.');
    return line;
  };
  const first = await nextLine();
  const ask = async text => {
    const answer = nextLine();
    child.stdin.write(text + '\n');
    return answer;
  };
  return { first, ask };
}
