// Notes that every later chat can read. They stay in one readable file on this PC.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const maxNotes = 300;

export const memoryTools = {
  memory: [
    'Save and find notes that last across chats, such as preferences and facts about a project. List them when the user refers to earlier work or preferences. Save only what the user would want remembered, and never passwords, keys or other secrets.',
    {
      action: z.enum(['list', 'save', 'delete']),
      text: z.string().min(1).max(2000).optional().describe('The note to save. One fact per note.'),
      query: z.string().max(200).optional().describe('List only notes that contain all these words.'),
      id: z.string().max(40).optional().describe('Note to delete, or to replace when saving.'),
    },
  ],
};

export function runMemoryTool({ action, text, query, id }) {
  const file = path.join(process.env.LOCALAPPDATA, 'BotSailer', 'memory.json');
  let notes = [];
  if (fs.existsSync(file)) {
    // Never overwrite a file that cannot be read, or its notes would be lost.
    try {
      notes = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      notes = undefined;
    }
    if (!Array.isArray(notes))
      throw Error('The notes in ' + file + ' are damaged. Ask the user to repair or remove it.');
  }
  const write = () => {
    const temp = file + '.' + randomUUID() + '.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(notes, null, 2));
    fs.renameSync(temp, file);
  };
  const at = id === undefined ? -1 : notes.findIndex(note => note.id === id);
  if (id !== undefined && action !== 'list' && at < 0) throw Error('No note has the id ' + id + '.');
  const saved = new Date().toISOString().slice(0, 10);
  if (action === 'save') {
    if (!text) throw Error('Give the text to save.');
    if (at >= 0) notes[at] = { ...notes[at], text, saved };
    else {
      if (notes.some(note => note.text === text)) return 'Already saved.';
      if (notes.length >= maxNotes) throw Error('There are ' + maxNotes + ' notes. Delete some first.');
      notes.push({ id: randomUUID().slice(0, 8), text, saved });
    }
    write();
    return 'Saved as ' + (at >= 0 ? id : notes.at(-1).id) + '.';
  }
  if (action === 'delete') {
    if (at < 0) throw Error('Give the id of the note to delete.');
    notes.splice(at, 1);
    write();
    return 'Deleted.';
  }
  const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const found = notes.filter(note => words.every(word => note.text.toLowerCase().includes(word)));
  if (!found.length) return notes.length ? 'No note matches. There are ' + notes.length + ' notes.' : 'No notes yet.';
  return found.map(note => `${note.id} (${note.saved}): ${note.text}`).join('\n');
}
