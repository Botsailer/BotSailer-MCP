import { describeTool, formatValue } from './approvals.mjs';

/** One line that identifies the call in the activity list. */
export function summarize(args) {
  const steps = Array.isArray(args.actions) ? args.actions.map(step => step.action).join(', ') : undefined;
  const first = args.edits?.[0]?.path ?? args.files?.join(', ') ?? args.paths?.join(', ');
  const text = args.command ?? args.url ?? args.path ?? steps ?? first ?? args.window ?? args.query ?? args.name ?? '';
  return formatValue(String(text || first || ''))
    .replace(/\s+/g, ' ')
    .slice(0, 200);
}

// Only send large tool payloads to the native window when the user opens a row.
export function createActivity(send) {
  let nextActivity = 0;
  const history = new Map();
  let selectedActivity;
  function sendDetails(id) {
    const call = history.get(id);
    if (!call) return;
    send({
      type: 'details',
      id,
      request: JSON.stringify({ name: call.name, arguments: call.args }, null, 2),
      response: call.result ? JSON.stringify(call.result, null, 2) : 'Waiting for the tool response...',
      command: call.args.command ?? call.args.code,
      output: call.result?.content
        ?.filter(part => part.type === 'text')
        .map(part => part.text)
        .join('\n'),
    });
  }

  function recordActivity(name, args) {
    const id = ++nextActivity;
    const call = { name, args };
    history.set(id, call);
    if (history.size > 100) history.delete(history.keys().next().value);
    const entry = { type: 'activity', id, title: describeTool(name), detail: summarize(args) };
    send({ ...entry, state: 'Running' });
    return (result, decision) => {
      if (!history.has(id)) return;
      call.result = result;
      const reason = { timeout: 'No answer', cancelled: 'Cancelled', stopped: 'Stopped', user: 'Declined' }[decision];
      send({ ...entry, state: reason ?? (result.isError ? 'Failed' : 'Done') });
      if (selectedActivity === id) sendDetails(id);
    };
  }

  return {
    recordActivity,
    select(id) {
      selectedActivity = id;
      if (id) sendDetails(id);
    },
    clear() {
      history.clear();
      selectedActivity = undefined;
      send({ type: 'cleared' });
    },
  };
}
