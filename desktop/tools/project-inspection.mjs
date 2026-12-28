import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { searchProjectFiles, searchTools, skip } from './file-search.mjs';

const location = z.string().max(512);
export const discovery = {
  ...searchTools,
  project_info: [
    'Identify top-level project files, package manager, npm scripts and dependency names. No commands run.',
    {
      path: location.optional(),
    },
  ],
  notebook: [
    'Inspect Jupyter cells and text output, or replace one cell source. Editing clears stale outputs and saves a recovery copy.',
    {
      path: location,
      cell: z.number().int().positive().optional().describe('1-based index'),
      new_source: z.string().max(32000).optional(),
    },
  ],
};

export function runInspectionTool(project, name, args) {
  if (name === 'search_files') return searchProjectFiles(project, args);
  const file = project.resolveProjectPath(args.path);
  if (name === 'project_info') {
    const items = fs.readdirSync(file);
    const pkg = items.includes('package.json')
      ? JSON.parse(project.readTextFile(project.resolveProjectPath(path.join(args.path ?? '.', 'package.json'))))
      : {};
    return JSON.stringify(
      {
        files: items.filter(n => !skip.has(n)).slice(0, 120),
        name: pkg.name,
        packageManager: pkg.packageManager,
        scripts: pkg.scripts,
        dependencies: Object.keys(pkg.dependencies ?? {}),
        devDependencies: Object.keys(pkg.devDependencies ?? {}),
      },
      null,
      2,
    );
  }
  if (!file.endsWith('.ipynb')) throw Error('Choose an .ipynb file.');
  const notebook = JSON.parse(project.readTextFile(file));
  const cell = notebook.cells[args.cell - 1];
  const join = part => (Array.isArray(part) ? part.join('') : String(part ?? ''));
  if (args.cell && !cell) throw Error('No such cell.');
  if (args.new_source !== undefined) {
    if (!cell) throw Error('Specify a cell number.');
    cell.source = args.new_source;
    if (cell.cell_type === 'code') {
      cell.outputs = [];
      cell.execution_count = null;
    }
    return (
      'Updated cell ' +
      args.cell +
      '. Recovery ID ' +
      project.replaceTextFile(file, JSON.stringify(notebook, null, 1) + '\n')
    );
  }
  if (!cell)
    return notebook.cells
      .map((c, i) => i + 1 + ' ' + c.cell_type + ' ' + join(c.source).split('\n')[0].slice(0, 120))
      .join('\n');
  return JSON.stringify({
    source: join(cell.source),
    outputs: cell.outputs?.map(o => join(o.text ?? o.data?.['text/plain'] ?? o.evalue)),
  });
}
