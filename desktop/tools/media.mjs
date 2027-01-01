// Pictures, videos and scanned pages in the project. The native window does the work with what is part of Windows.
import path from 'node:path';
import { z } from 'zod';

const file = z
  .string()
  .min(1)
  .max(512)
  .describe('Project file or absolute drive path with Autonomous access to all drives.');
const place = z.number().min(-20000).max(20000);
const page = z.number().int().min(1).max(10000).optional().describe('Page of a PDF. Default 1.');

export const mediaTools = {
  view_media: [
    'Look at a picture, a PDF page or a video from the project. A video comes back as one picture with frames spread over its length and their times, so you can check a video you made. No sound.',
    {
      path: file,
      page,
      frames: z.number().int().min(1).max(25).optional().describe('How many frames of a video. Default 9.'),
      from: z.number().min(0).optional().describe('Start in seconds. Use from and to for a closer look at a part.'),
      to: z.number().min(0).optional().describe('End in seconds.'),
      zoom: z
        .strictObject({ x: place, y: place, width: z.number().min(8), height: z.number().min(8) })
        .optional()
        .describe('Show this part of a picture at full detail, in pixels of the original.'),
    },
  ],
  read_image_text: [
    'Read the text in a photo, scan, screenshot or scanned PDF page as text (OCR), with the columns of tables and receipts kept. Works offline and without vision. Printed text works well, handwriting often does not.',
    {
      path: file,
      page,
      language: z.string().min(2).max(20).optional().describe('Such as en or de-DE. Default is the Windows language.'),
    },
  ],
  annotate_image: [
    'Draw boxes, arrows, highlights and labels on a picture and save it as a new file. Returns the result as a picture.',
    {
      path: file,
      page,
      save_as: z
        .string()
        .min(1)
        .max(512)
        .regex(/\.(png|jpe?g)$/i, 'Use .png or .jpg.')
        .describe('New file in the project, .png or .jpg.'),
      overwrite: z.boolean().optional().describe('Replace save_as if it exists. A recovery copy is kept.'),
      marks: z
        .array(
          z.strictObject({
            type: z.enum(['box', 'ellipse', 'arrow', 'line', 'highlight', 'cover', 'text']),
            x: place.describe('First corner, or start of an arrow or line, in pixels of the original.'),
            y: place,
            to_x: place.optional().describe('Opposite corner, or the tip of an arrow.'),
            to_y: place.optional(),
            text: z.string().max(200).optional().describe('Label for the shape, or the text itself.'),
            color: z.string().max(20).optional().describe('Name or #rrggbb. Default red.'),
            size: z.number().min(1).max(400).optional().describe('Line width, or letter height for text.'),
          }),
        )
        .min(1)
        .max(60),
    },
  ],
};

export async function runMediaTool(screen, project, name, args, signal, remainingMs) {
  if (!screen) throw Error('This tool needs the BotSailer window. Start BotSailer.exe normally.');
  const { path: input, save_as: target, overwrite, ...options } = args;
  const source = project.resolveProjectPath(input);
  if (target) {
    options.marks.forEach((mark, i) => {
      if (mark.type === 'text' ? !mark.text : mark.to_x === undefined || mark.to_y === undefined)
        throw Error(`Mark ${i + 1} (${mark.type}) needs ${mark.type === 'text' ? 'text' : 'to_x and to_y'}.`);
    });
    if (!overwrite && project.exists(target)) throw Error(target + ' already exists. Use another name or overwrite.');
    options.jpeg = /\.jpe?g$/i.test(target);
  }
  const { text, image, saved } = await screen.call(
    name,
    { ...options, file: path.normalize(source) },
    { signal, timeoutMs: Math.max(3000, remainingMs) },
  );
  const images = image ? [{ data: image, mimeType: 'image/jpeg' }] : undefined;
  if (!target) return { text, images };
  const change = project.writeSavedFile(target, Buffer.from(saved, 'base64'));
  return {
    text: `Saved ${target}. Recovery ID ${change.recovery_id}. ${text}`,
    changes: [{ ...change, path: target, added: 0, removed: 0 }],
    images,
  };
}
