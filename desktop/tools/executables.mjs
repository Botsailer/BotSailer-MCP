import fs from 'node:fs';
import path from 'node:path';

// Windows looks in the working directory first, where a project could plant a git.exe.
// Resolve installed tools ahead of the project. Do not search the working directory,
// parse user-provided arguments, or rely on .cmd/.ps1 wrappers.
export function locateExecutable(names) {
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
