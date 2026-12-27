// Pure helpers (no chrome APIs), checked by lib.test.ts.
import type { ConnectionType } from './mcp';

export const isWindowsHelper = (platform: string, type: ConnectionType, uri: string) =>
  platform.startsWith('Win') && type === 'sse' && uri === 'http://localhost:3006/sse';

/** Turns a value from the address bar into one site's permission pattern; null if it is not a plain web origin. */
export const parseSite = (value: string | null): { host: string; pattern: string } | null => {
  try {
    const u = new URL(value ?? '');
    // "*" is legal in a URL host but would widen the permission to many sites.
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.hostname.includes('*')) return null;
    return { host: u.hostname, pattern: `${u.protocol}//${u.hostname}/*` };
  } catch {
    return null;
  }
};

/** A granted origin in the form chrome.permissions expects. */
export const originPattern = (origin: string) => (origin.endsWith('/*') ? origin : `${origin.replace(/\/$/, '')}/*`);
