import type { AdapterPlugin } from '../plugins/plugin-types';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** The pictures in a tool result as files, ready to attach to the chat. */
export function imagesIn(result: unknown): File[] {
  const content = (result as { content?: unknown } | null | undefined)?.content;
  if (!Array.isArray(content)) return [];
  const files: File[] = [];
  for (const item of content) {
    const extension = EXTENSIONS[item?.mimeType];
    if (item?.type !== 'image' || !extension || typeof item.data !== 'string' || files.length === 4) continue;
    try {
      const bytes = Uint8Array.from(atob(item.data), ch => ch.charCodeAt(0));
      const name = `BotSailer-image-${Date.now()}-${files.length + 1}.${extension}`;
      files.push(new File([bytes], name, { type: item.mimeType }));
    } catch {
      // Not valid Base64. The text of the result still arrives.
    }
  }
  return files;
}

export const NO_IMAGE_NOTE =
  '\n[The picture could not be attached to this chat. Use read_window to get the contents of a window as text.]';

/** Attach pictures through the site's own upload. Returns a note for the AI if that is not possible. */
export async function attachImages(adapter: AdapterPlugin | null | undefined, images: File[]): Promise<string> {
  if (!images.length) return '';
  try {
    if (!adapter?.attachFile || !adapter.capabilities.includes('file-attachment')) return NO_IMAGE_NOTE;
    for (const image of images) if (!(await adapter.attachFile(image))) return NO_IMAGE_NOTE;
    return '';
  } catch {
    return NO_IMAGE_NOTE;
  }
}

/** Put a note inside the result, so the AI reads it as part of the tool's answer. */
export const withNote = (result: string, note: string): string =>
  note ? result.replace(/\n<\/function_result>\s*$/, () => note + '\n</function_result>') : result;
