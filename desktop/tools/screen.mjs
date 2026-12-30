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
  .describe('Element from read_window, such as "e12".');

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
    'Take a screenshot of the screen or one window and attach it to the chat. If you cannot see images, use read_window.',
    {
      window: windowName.optional(),
      monitor: z.number().int().min(1).max(16).optional().describe('Defaults to the main monitor.'),
      zoom: z
        .strictObject({ x: position, y: position, width: z.number().min(8), height: z.number().min(8) })
        .optional()
        .describe('Show this part of the latest screenshot at full detail. In pixels of that image.'),
    },
  ],
  control_computer: [
    'Click, type, press keys, scroll and drag on the PC. x and y are pixels in the latest screenshot. Returns a new screenshot.',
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
            ]),
            x: position.optional(),
            y: position.optional(),
            element: element.optional(),
            to_x: position.optional().describe('End of a drag.'),
            to_y: position.optional(),
            amount: z.number().int().min(-50).max(50).optional().describe('Scroll steps. Positive scrolls down.'),
            text: z.string().max(5000).optional().describe('Text to type where the cursor is.'),
            keys: z
              .string()
              .max(200)
              .optional()
              .describe('Keys to press, such as "ctrl+s" or "down down enter". Separate presses with spaces.'),
            window: windowName.optional().describe('Window to bring to the front with focus.'),
            seconds: z.number().min(0.1).max(10).optional().describe('How long to wait.'),
          }),
        )
        .min(1)
        .max(20)
        .describe('Steps in order. Stops at the first one that fails.'),
      screenshot: z.boolean().optional().describe('Set to false to skip the new screenshot.'),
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
    if (/click|move|drag/.test(step.action) && !step.element && (step.x === undefined || step.y === undefined))
      missing.unshift('x and y, or element');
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
