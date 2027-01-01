// Decides which tool calls run without asking. The switches are the only source of truth, so what the window
// shows is always what applies. They start off each time BotSailer opens.

// These tools reach beyond files and commands, so they have their own switch on top of the chat switches.
export const screenSwitch = {
  list_windows: 'screen',
  read_window: 'screen',
  take_screenshot: 'screen',
  control_computer: 'control',
};

const titles = {
  annotate_image: 'Draw on a picture',
  cancel_command: 'Stop a command',
  check_types: 'Check code for errors',
  control_computer: 'Use the mouse and keyboard',
  create_directory: 'Create a folder',
  create_file: 'Create a file',
  delete_file: 'Delete a file',
  edit_file: 'Edit files',
  file_info: 'Look at file details',
  git_changes: 'Read Git changes',
  git_restore: 'Restore files from Git',
  github_actions: 'Read GitHub Actions',
  http_request: 'Send a web request',
  inspect_symbol: 'Look up code',
  list_files: 'List files',
  list_skills: 'List installed skills',
  list_windows: 'List open windows',
  market_data: 'Get market prices',
  memory: 'Use saved notes',
  move_file: 'Move a file',
  news_feed: 'Get news',
  notebook: 'Open a notebook',
  project_info: 'Read project details',
  read_file: 'Read a file',
  read_image_text: 'Read the text in a picture',
  read_window: 'Read the text in a window',
  restore_file: 'Restore a saved file',
  run_command: 'Run a project command',
  run_python: 'Run a Python script',
  run_terminal: 'Run a terminal command',
  search_files: 'Search files',
  take_screenshot: 'Take a screenshot',
  undo_changes: 'Undo file changes',
  use_skill: 'Load a skill',
  view_media: 'Look at a picture or video',
};
const warnings = {
  run_command: 'Project and dependency scripts run with your Windows account permissions.',
  run_terminal: 'Runs with your Windows account permissions and can change anything on this PC, not only the project.',
  run_python:
    'Runs with your Windows account permissions and can change anything on this PC. Listed packages are downloaded from PyPI.',
  memory: 'Saved notes stay on this PC, and any later AI chat that uses BotSailer can read them.',
  view_media: 'The AI chat receives the picture.',
  market_data: 'The symbols are sent to Yahoo Finance.',
  news_feed: 'The search is sent to Google News, or the request to the shown feed.',
  http_request: 'Sent from this PC. It can reach local services and carry the shown headers.',
  delete_file: 'The original is removed after a recovery copy is saved.',
  take_screenshot: 'The AI chat receives the picture, the text in the window and the titles of your open windows.',
  list_windows: 'The AI chat receives the titles of your open windows.',
  read_window: 'The AI chat receives the text in that window.',
  control_computer:
    'Clicks and typing happen in your real apps. There is no undo. The AI chat then receives a picture and the text of the window.',
};

export const describeTool = name => titles[name] ?? name;
export const warningFor = name => warnings[name] ?? 'The result can be sent to the AI chat.';

// Control and direction characters could make a harmful argument look harmless.
export const formatValue = value =>
  (typeof value === 'string' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
    ? value
    : JSON.stringify(value)
  ).replace(
    /[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );

/** Using the PC returns pictures of it, so control always includes the screen and never outlasts it. */
function flip(switches, name, on) {
  if (name === 'anypath' && !switches.autonomous) return;
  if (name === 'autonomous' && !on) switches.anypath = false;
  switches[name] = on;
  if (name === 'control' && on) switches.screen = true;
  if (name === 'screen' && !on) switches.control = false;
}

const allOff = () => ({ autonomous: false, anypath: false, everything: false, screen: false, control: false });

/**
 * onChange runs when a switch or the trusted extension changes, onRequest when a call needs an answer,
 * onDecision when a call was allowed or declined.
 */
export function createApprovals({ extension, onChange, onRequest, onDecision, timeoutMs = 22000 } = {}) {
  let switches = allOff();
  // The server handles one call at a time, so at most one is waiting.
  let pending;
  let lastId = 0;

  const chatIsCovered = request => switches.everything || (!!request.automation && switches.autonomous);
  function isCovered(request) {
    const own = screenSwitch[request.name];
    if (!chatIsCovered(request) || (own && !switches[own])) return false;
    // The switches belong to one browser extension. Another one that finds this port has to ask.
    if (!extension) {
      extension = request.origin;
      onChange?.();
    }
    return extension === request.origin;
  }

  /** What "Always allow" turns on for this call. */
  function describeAlways(request) {
    if (extension && extension !== request.origin) return 'Trust this extension';
    if (!chatIsCovered(request)) return request.automation ? 'Always, Autonomous chats' : 'Always, all chats';
    return screenSwitch[request.name] === 'control' ? 'Always, screen and mouse' : 'Always, screen';
  }

  function settle(allowed, how) {
    const request = pending;
    if (!request) return;
    pending = undefined;
    clearTimeout(request.timer);
    request.signal.removeEventListener('abort', request.onAbort);
    onRequest?.(undefined);
    onDecision?.(request, allowed, how);
    if (!allowed) request.onDecline?.(how);
    request.resolve(allowed);
  }

  function changed() {
    onChange?.();
    if (pending && isCovered(pending)) settle(true, 'switch');
  }

  return {
    get switches() {
      return { ...switches };
    },
    get extension() {
      return extension;
    },
    allowsAnyPath(origin, automation) {
      return !!automation && !!extension && extension === origin && switches.autonomous && switches.anypath;
    },
    setSwitch(name, on) {
      if (!Object.hasOwn(switches, name) || switches[name] === !!on) return;
      flip(switches, name, !!on);
      changed();
    },
    /** Every switch off and the waiting call declined. */
    stopAll() {
      switches = allOff();
      onChange?.();
      settle(false, 'stopped');
    },
    /** id is the request the user looked at, so a late click cannot answer the next one. */
    answer(id, choice) {
      if (!pending || pending.id !== id) return;
      if (choice === 'always') {
        const request = pending;
        const own = screenSwitch[request.name];
        // Trusting another extension must not also hand it switches the user did not see mentioned.
        if (extension && extension !== request.origin) switches = allOff();
        else {
          if (!chatIsCovered(request)) switches[request.automation ? 'autonomous' : 'everything'] = true;
          if (own) flip(switches, own, true);
        }
        extension = request.origin;
        onChange?.();
      } else if (choice === 'allow') {
        if (!extension) {
          extension = pending.origin;
          onChange?.();
        }
      }
      settle(choice === 'allow' || choice === 'always', 'user');
    },
    request(name, args, origin, signal, _session, automation, onDecline) {
      if (signal.aborted) return Promise.resolve(false);
      const request = { id: ++lastId, name, args, origin, automation, signal, onDecline };
      if (isCovered(request)) {
        onDecision?.(request, true, 'switch');
        return Promise.resolve(true);
      }
      return new Promise(resolve => {
        request.resolve = resolve;
        request.always = describeAlways(request);
        request.unknownExtension = !!extension && extension !== origin;
        request.timeoutMs = timeoutMs;
        request.timer = setTimeout(() => settle(false, 'timeout'), timeoutMs);
        request.onAbort = () => settle(false, 'cancelled');
        signal.addEventListener('abort', request.onAbort, { once: true });
        pending = request;
        onRequest?.(request);
      });
    },
  };
}
