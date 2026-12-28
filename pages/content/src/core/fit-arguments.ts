type Schema = { type?: string | string[]; properties?: Record<string, Schema>; items?: Schema };

// Names other coding agents use for the same thing.
const aliases: Record<string, string> = {
  old_string: 'old_text',
  new_string: 'new_text',
  old_str: 'old_text',
  new_str: 'new_text',
  file_path: 'path',
  filename: 'path',
  is_regexp: 'regex',
  include_pattern: 'glob',
  pattern: 'query',
};
const snake = (key: string) => key.replace(/[A-Z]/g, ch => '_' + ch.toLowerCase());

function fitValue(schema: Schema | undefined, value: unknown): unknown {
  const types = ([] as string[]).concat(schema?.type ?? []);
  if (typeof value === 'string' && types.length && !types.includes('string')) {
    try {
      const parsed: unknown = JSON.parse(value);
      const kind = Array.isArray(parsed) ? 'array' : typeof parsed;
      if (types.includes(kind) || (types.includes('integer') && Number.isInteger(parsed))) value = parsed;
    } catch {
      // Leave it for the tool to report.
    }
  }
  if (Array.isArray(value)) return schema?.items ? value.map(item => fitValue(schema.items, item)) : value;
  return value && typeof value === 'object' ? fitArguments(schema, value as Record<string, unknown>) : value;
}

/** Correct common slips that have one meaning: "12" for 12, a list sent as text, or another agent's parameter name. */
export function fitArguments(schema: Schema | undefined, args: Record<string, unknown>): Record<string, unknown> {
  const properties = schema?.properties;
  if (!properties) return args;
  const fitted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const name = [key, snake(key), aliases[snake(key)]].find(
      option => option && Object.hasOwn(properties, option) && (option === key || !Object.hasOwn(args, option)),
    );
    fitted[name ?? key] = fitValue(name ? properties[name] : undefined, value);
  }
  return fitted;
}
