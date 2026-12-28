/**
 * Errors that need no report. "page": Chrome's notice that a layout took one more frame, which any part of
 * the page can cause. "reloaded": this tab still runs the script from before the extension was reloaded or updated.
 */
export function expectedError(message: unknown): 'page' | 'reloaded' | undefined {
  const text = String(message ?? '');
  if (/^(Uncaught )?(Error: )?ResizeObserver loop /.test(text)) return 'page';
  if (/extension context invalidated/i.test(text)) return 'reloaded';
  return undefined;
}
