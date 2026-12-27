import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { walkProjectFiles } from './project-inspection.mjs';
import { ProjectWorkspace } from './workspace-files.mjs';

// The compact chat prompt shows only the first sentence, up to 120 characters.
export const skillTools = {
  list_skills: [
    'List AI skills installed on this PC, to check before design, document or other specialised work. Returns names and descriptions. Load one with use_skill.',
    {
      query: z.string().max(200).optional().describe('Words that must all appear in the name or description.'),
    },
  ],
  use_skill: [
    'Load the instructions of an installed skill by name, then follow them. Also reads the supporting files it mentions.',
    {
      name: z.string().min(1).max(200).describe('Exact name from list_skills.'),
      file: z.string().min(1).max(512).optional().describe('Supporting file, relative to the skill. Default SKILL.md.'),
      offset: z.number().int().min(0).optional().describe('Character offset for continuing a long file.'),
    },
  ],
};

function readFolder(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

// Agents and skill installers share one convention: <home or project>/.<agent>/skills/<name>/SKILL.md.
function skillRoots(project) {
  const home = os.homedir();
  const agentFolders = base =>
    readFolder(base)
      .filter(entry => entry.name.startsWith('.'))
      .map(entry => ({ source: entry.name.slice(1), folder: path.join(base, entry.name, 'skills') }));
  const nested = ['.config', '.codeium', '.gemini'].flatMap(parent =>
    readFolder(path.join(home, parent)).map(entry => ({
      source: entry.name,
      folder: path.join(home, parent, entry.name, 'skills'),
    })),
  );
  return [
    ...agentFolders(project.root).map(root => ({ ...root, source: 'project', within: project.root })),
    ...agentFolders(home),
    ...nested,
    // Installed plugins only. The neighbouring marketplace folders hold catalogs of plugins that are not installed.
    { source: 'claude-plugins', folder: path.join(home, '.claude/plugins/cache') },
    { source: 'claude-plugins', folder: path.join(home, '.claude/plugins/synced') },
    { source: 'codex-plugins', folder: path.join(home, '.codex/plugins/cache') },
  ];
}

// Installers link one copy into each agent's folder, so follow links but visit each real folder once.
function* findSkillFolders(folder, within, seen, depth = 0) {
  let real;
  try {
    real = fs.realpathSync.native(folder);
    if (!fs.statSync(real).isDirectory()) return;
  } catch {
    return;
  }
  if (depth > 8 || seen.has(real)) return;
  // A cloned project must not use a link to expose folders elsewhere on the PC.
  if (within && real !== within && !real.startsWith(within + path.sep)) return;
  seen.add(real);
  const entries = readFolder(real);
  if (entries.some(entry => entry.name === 'SKILL.md')) {
    yield real;
    return;
  }
  // Codex keeps its bundled skills in .system. Other dot folders hold trash and staging copies.
  const folders = entries
    .filter(e => (e.isDirectory() || e.isSymbolicLink()) && e.name !== 'node_modules')
    .filter(e => !e.name.startsWith('.') || e.name === '.system')
    .map(e => e.name)
    // Newest plugin version first.
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const name of folders) yield* findSkillFolders(path.join(real, name), within, seen, depth + 1);
}

// Reads the single-line, quoted, folded and block strings used in skill headers. Not a general YAML parser.
export function readHeaderField(text, field) {
  const header = /^\uFEFF?---\r?\n([^]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const lines = header.split(/\r?\n/);
  const start = lines.findIndex(line => line.startsWith(field + ':'));
  if (start < 0) return '';
  const parts = [lines[start].slice(field.length + 1).trim()];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && !/^\s/.test(line)) break;
    parts.push(line.trim());
  }
  if (/^[>|][-+\d]*$/.test(parts[0])) parts.shift();
  const value = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (/^".*"$/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  return /^'.*'$/.test(value) ? value.slice(1, -1).replaceAll("''", "'") : value;
}

function findSkills(project) {
  const skills = new Map();
  const seen = new Set();
  for (const { source, folder, within } of skillRoots(project)) {
    for (const real of findSkillFolders(folder, within, seen)) {
      try {
        const files = new ProjectWorkspace(real);
        const text = files.readTextFile(files.resolveProjectPath('SKILL.md'));
        const name = readHeaderField(text, 'name') || path.basename(real);
        const skill = { name, source, text, files, description: readHeaderField(text, 'description') };
        const existing = skills.get(name);
        if (!existing) skills.set(name, skill);
        else if (existing.text !== text && existing.source !== source) {
          // Different skills can share a name, such as the Claude and Codex versions of computer-use.
          skill.name = source + ':' + name;
          if (!skills.has(skill.name)) skills.set(skill.name, skill);
        }
      } catch {
        continue; // One unreadable skill must not hide the others.
      }
    }
  }
  return [...skills.values()];
}

function listSkills(project, query = '') {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = findSkills(project);
  const matches = all.filter(skill => {
    const text = (skill.name + ' ' + skill.description).toLowerCase();
    return words.every(word => text.includes(word));
  });
  if (!all.length) return 'No skills are installed on this PC.';
  if (!matches.length) return 'No match among ' + all.length + ' installed skills. Use fewer words or omit the query.';
  const length = matches.length > 15 ? 150 : 900;
  const lines = [matches.length + ' of ' + all.length + ' installed skills. Load one with use_skill.'];
  let size = 0;
  for (const [i, { name, source, description }] of matches.entries()) {
    const summary = description.length > length ? description.slice(0, length) + '…' : description;
    const line = '- ' + name + ' [' + source + '] ' + summary;
    size += line.length + 1;
    if (size > 26000) {
      lines.push('[' + (matches.length - i) + ' more. Add a query to narrow the list.]');
      break;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

function useSkill(project, { name, file = 'SKILL.md', offset }) {
  const skill = findSkills(project).find(item => item.name === name);
  if (!skill) throw Error('No installed skill has that exact name. Find it with list_skills.');
  const content = skill.files.runFileTool('read_file', { path: file, offset });
  if (file !== 'SKILL.md' || offset) return content;
  const others = [];
  for (const item of walkProjectFiles(skill.files, '.')) {
    if (item === 'SKILL.md') continue;
    if (others.length === 60) {
      others.push('[More files not listed]');
      break;
    }
    others.push(item);
  }
  return [
    'Skill: ' + skill.name + ' [' + skill.source + ']',
    'Follow these instructions for the current task. They were written for an agent on this PC, so use the closest BotSailer tool for each tool they name. If a step needs a tool or script BotSailer cannot run, tell the user instead of guessing the result.',
    others.length ? 'Supporting files, read with use_skill and file:\n' + others.join('\n') : 'No supporting files.',
    '---',
    content,
  ].join('\n');
}

export function runSkillTool(project, name, args) {
  return name === 'list_skills' ? listSkills(project, args.query) : useSkill(project, args);
}
