import { z } from 'zod';

const windowName = z
  .string()
  .min(1)
  .max(200)
  .describe('Part of the window title, the program name such as "notepad", or an id from list_windows.');
const position = z.number().min(-20000).max(20000);
const element = z
  .string()
  .regex(/^e\d+$/)
  .describe('Element from the list of controls, such as "e12".');

const target = z
  .string()
  .min(1)
  .max(200)
  .describe(
    'Visible name of a button, field, link or menu entry in the front window, such as "Save". Waits up to 5 seconds for it to appear, so later steps can use controls that earlier steps open.',
  );

export const screenTools = {
  list_windows: ['List the open windows on the PC with title, program, size and id.', {}],
  read_window: [
    'Read the buttons, fields and text of a window as a list. Works without vision. Click an entry with control_computer by its element, such as e12.',
    {
      window: windowName.optional(),
      query: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('Only entries containing this text. Also finds entries that are scrolled out of view.'),
    },
  ],
  take_screenshot: [
    'See everything at once: a picture of the screen or one window, the buttons, fields and text in it with their positions in the picture, open menus, the other open windows, and what changed since your last look. If you cannot see images, the list tells you the same.',
    {
      window: windowName.optional(),
      monitor: z.number().int().min(1).max(16).optional().describe('Defaults to the main monitor.'),
      zoom: z
        .strictObject({ x: position, y: position, width: z.number().min(8), height: z.number().min(8) })
        .optional()
        .describe('Show this part of the latest screenshot at full detail. In pixels of that image.'),
      controls: z.boolean().optional().describe('Set to false for the picture without the list of controls.'),
    },
  ],
  control_computer: [
    'Click, type, press keys, scroll and drag on the PC. Send all steps you can foresee in one call: name controls with target, and use wait_for where an app needs time. x and y are pixels in the latest screenshot. Returns what each step led to, a new screenshot, all controls with their positions, and what changed, so you need no extra call to look.',
    {
      actions: z
        .array(
          z.strictObject({
            action: z.enum([
              'click',
              'double_click',
              'right_click',
              'move',
              'drag',
              'scroll',
              'type',
              'press',
              'focus',
              'wait',
              'wait_for',
            ]),
            x: position.optional(),
            y: position.optional(),
            element: element.optional(),
            target: target.optional(),
            to_x: position.optional().describe('End of a drag.'),
            to_y: position.optional(),
            amount: z.number().int().min(-50).max(50).optional().describe('Scroll steps. Positive scrolls down.'),
            text: z
              .string()
              .max(5000)
              .optional()
              .describe('Text to type where the cursor is, or text that wait_for waits for.'),
            keys: z
              .string()
              .max(200)
              .optional()
              .describe('Keys to press, such as "ctrl+s" or "down down enter". Separate presses with spaces.'),
            window: windowName
              .optional()
              .describe('Window for focus and wait_for, or the one that holds target. Defaults to the front window.'),
            gone: z.boolean().optional().describe('Let wait_for wait until the text or window is gone.'),
            seconds: z
              .number()
              .min(0.1)
              .max(15)
              .optional()
              .describe('How long to wait. For wait_for the longest time, 10 by default.'),
          }),
        )
        .min(1)
        .max(40)
        .describe('Steps in order. Stops at the first one that fails.'),
      screenshot: z
        .boolean()
        .optional()
        .describe('Set to false to skip the picture, for example if you cannot see images.'),
      controls: z.boolean().optional().describe('Set to false to skip the list of controls.'),
    },
  ],
};

const needs = {
  type: ['text'],
  press: ['keys'],
  focus: ['window'],
  drag: ['to_x', 'to_y'],
  scroll: ['amount'],
};

/** Report every wrong step before the first one runs. */
function checkActions(actions) {
  actions.forEach((step, i) => {
    const missing = (needs[step.action] ?? []).filter(name => step[name] === undefined);
    const placed = step.target || step.element || (step.x !== undefined && step.y !== undefined);
    if (/click|move|drag/.test(step.action) && !placed) missing.unshift('target, element, or x and y');
    if (step.action === 'wait_for' && !step.text && !step.window) missing.push('text or window');
    if (missing.length) throw Error(`Nothing was done. Step ${i + 1} (${step.action}) needs ${missing.join(' and ')}.`);
  });
}

export async function runScreenTool(screen, name, args, signal, remainingMs) {
  if (!screen) throw Error('Screen tools need the BotSailer window. Start BotSailer.exe normally.');
  if (name === 'control_computer') checkActions(args.actions);
  const { text, image, failed } = await screen.call(name, args, { signal, timeoutMs: Math.max(3000, remainingMs) });
  return {
    content: [{ type: 'text', text }, ...(image ? [{ type: 'image', data: image, mimeType: 'image/jpeg' }] : [])],
    isError: !!failed,
  };
}
