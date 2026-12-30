import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import sea from 'node:sea';
import { ProjectWorkspace } from './tools/workspace-files.mjs';
import { createLocalMcpServer } from './local-mcp-server.mjs';
import { createApprovals, describeTool, formatValue, warningFor } from './approvals.mjs';
import { prepareExtension } from './bundled-extension.mjs';
import { findUpdate, installUpdate, releasePage, removeOldVersion, version } from './updates.mjs';
import { WindowProcess } from './window-process.mjs';

// The extension expects 3006. Tests use another port, so they can run next to an open BotSailer.
const port = Number(process.env.BOTSAILER_PORT) || 3006;
const dataFolder = path.join(process.env.LOCALAPPDATA, 'BotSailer');
const recovery = path.join(dataFolder, 'Recovery');
const settingsFile = path.join(dataFolder, 'settings.json');

/** Remembers the last project and the browser extension. Switches are deliberately not saved. */
function readSettings() {
  try {
    const { project, extension, connected } = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return {
      connected: connected === true,
      project: typeof project === 'string' ? project : undefined,
      extension: typeof extension === 'string' ? extension : undefined,
    };
  } catch {
    return {};
  }
}
function saveSettings(settings) {
  try {
    fs.mkdirSync(dataFolder, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
  } catch {
    // Only a convenience. BotSailer works without it.
  }
}

const portProblem = error =>
  error.code === 'EADDRINUSE'
    ? `Port ${port} is busy. Close the other BotSailer window or MCP proxy first.`
    : error.message;

/** One line that identifies the call in the activity list. */
function summarize(args) {
  const steps = Array.isArray(args.actions) && args.actions.map(step => step.action).join(', ');
  const first = args.edits?.[0]?.path ?? args.files?.join(', ') ?? args.paths?.join(', ');
  const text = args.command ?? args.url ?? args.path ?? steps ?? first ?? args.window ?? args.query ?? args.name ?? '';
  return formatValue(String(text || first || ''))
    .replace(/\s+/g, ' ')
    .slice(0, 200);
}

const formatDetails = args =>
  Object.entries(args)
    .map(([key, value]) => {
      const text = formatValue(typeof value === 'object' ? JSON.stringify(value, null, 2) : value);
      return key + ': ' + (text.includes('\n') ? '\n' + text : text);
    })
    .join('\n') || 'No details. This tool takes no settings.';

function runWindow(folder) {
  const settings = readSettings();
  const window = new WindowProcess();
  let server;
  let project;
  let status = 'setup';
  let error;
  let connections = 0;
  let lastAllowed;
  let extension = {};
  try {
    extension = { folder: prepareExtension(dataFolder) };
  } catch (problem) {
    extension = { error: 'Could not unpack the browser extension. ' + problem.message };
  }

  const approvals = createApprovals({
    extension: settings.extension,
    onChange() {
      if (settings.extension !== approvals.extension) {
        settings.extension = approvals.extension;
        saveSettings(settings);
      }
      showState();
    },
    onRequest(request) {
      if (!request) return window.send({ type: 'request', id: 0 });
      const { id, name, args, origin, automation, always, unknownExtension, timeoutMs } = request;
      window.send({
        type: 'request',
        id,
        title: describeTool(name),
        source: unknownExtension
          ? 'From a different browser extension than before: ' + origin
          : name + (automation ? ', from an Autonomous chat' : ', from a chat'),
        details: formatDetails(args),
        warning: warningFor(name),
        always,
        timeoutMs,
      });
    },
    onDecision(request, allowed, how) {
      if (allowed) lastAllowed = request;
      const problem = { timeout: 'No answer', cancelled: 'Cancelled', stopped: 'Stopped' }[how] ?? 'Declined';
      showActivity(request, allowed ? 'Running' : problem);
    },
  });

  function showActivity(request, state) {
    const { id, name, args } = request;
    window.send({ type: 'activity', id, title: describeTool(name), detail: summarize(args), state });
  }
  function showState() {
    const { switches } = approvals;
    window.send({ type: 'state', project: project?.root ?? null, status, error, connections, switches });
  }

  let update;
  let isUpdating = false;
  const showUpdate = (text, action, enabled = true) => window.send({ type: 'update', text, action, enabled });
  async function checkForUpdate() {
    if (isUpdating) return;
    const own = 'Version ' + version;
    showUpdate(own + ', checking for updates', 'Check for updates', false);
    try {
      update = await findUpdate();
      if (update) showUpdate(`Version ${update.version} is ready. You have ${version}.`, 'Update and restart');
      else showUpdate(own + ', up to date', 'Check for updates');
    } catch {
      update = undefined;
      showUpdate(own + '. Could not reach GitHub to check for updates.', 'Check again');
    }
  }
  async function installNewVersion() {
    if (isUpdating) return;
    // Only the packaged EXE can replace itself.
    if (!sea.isSea()) return window.send({ type: 'open', address: releasePage });
    isUpdating = true;
    let shown;
    try {
      await installUpdate(update, process.execPath, percent => {
        if (percent !== shown) showUpdate(`Downloading version ${update.version}: ${percent}%`, 'Updating', false);
        shown = percent;
      });
      // Free the port first, so the new version can take it.
      server?.stop();
      spawn(process.execPath, process.argv.slice(2), { detached: true, stdio: 'ignore' }).unref();
      quit();
    } catch (problem) {
      isUpdating = false;
      update = undefined;
      showUpdate('Update failed. ' + problem.message, 'Check again');
      window.send({ type: 'open', address: releasePage });
    }
  }

  function openProject(target) {
    try {
      project = new ProjectWorkspace(target, recovery);
    } catch (problem) {
      [status, error] = [server ? status : 'setup', 'Could not open that folder. ' + problem.message];
      return showState();
    }
    settings.project = project.root;
    saveSettings(settings);
    approvals.stopAll();
    server?.stop();
    const own = (server = createLocalMcpServer(project, approvals.request, {
      screen: window,
      onConnections(count) {
        if (server !== own) return;
        connections = count;
        if (count && !settings.connected) {
          settings.connected = true;
          saveSettings(settings);
        }
        showState();
      },
      onResult(_name, ok) {
        if (lastAllowed) showActivity(lastAllowed, ok ? 'Done' : 'Failed');
        lastAllowed = undefined;
      },
    }));
    [status, error, connections] = ['starting', undefined, 0];
    own.on('error', problem => {
      if (server !== own) return;
      [status, error] = [problem.code === 'EADDRINUSE' ? 'busy' : 'error', portProblem(problem)];
      showState();
    });
    own.listen(port, '127.0.0.1', () => {
      status = 'ready';
      showState();
    });
    showState();
  }

  window.on('message', message => {
    if (message.type === 'switch') approvals.setSwitch(message.name, message.on);
    else if (message.type === 'answer') approvals.answer(message.id, message.choice);
    else if (message.type === 'stop') approvals.stopAll();
    else if (message.type === 'project') openProject(message.path);
    else if (message.type === 'retry' && project) openProject(project.root);
    else if (message.type === 'update') void (update ? installNewVersion() : checkForUpdate());
  });
  const quit = () => {
    server?.stop();
    window.close();
    process.exit();
  };
  window.on('exit', quit);
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);

  window.send({ type: 'extension', ...extension, wanted: !settings.connected });
  if (sea.isSea()) void removeOldVersion(process.execPath);
  void checkForUpdate();
  setInterval(checkForUpdate, 6 * 3600000).unref();

  const first = folder ?? settings.project;
  if (first && (folder || fs.existsSync(first))) openProject(first);
  else showState();
}

/** For scripts and tests: the same rules, answered over standard input. */
function runConsole(folder) {
  if (!folder) throw Error('Name a project folder: BotSailer.exe --console <project-folder>');
  const terminal = createInterface({ input: process.stdin });
  const window = new WindowProcess({ hidden: true });
  let waiting;
  const approvals = createApprovals({
    onRequest(request) {
      waiting = request;
      if (!request) return;
      console.log('\nRequest from', request.origin);
      console.log('Operation', request.name);
      console.log(formatDetails(request.args));
      console.log(warningFor(request.name));
      if (request.automation) console.log('AUTO  Allow all Autonomous chats');
      console.log('Y  Allow once\nA  Allow all chats until MANUAL\nEnter  Decline\nAnswer within 22 seconds.');
    },
    onDecision(request, allowed) {
      console.log(allowed ? 'Allowed' : 'Declined', request.name, summarize(request.args));
    },
  });
  terminal.on('line', line => {
    const choice = line.trim().toUpperCase();
    if (choice === 'MANUAL') return approvals.stopAll();
    if (!waiting) return;
    if (choice === 'A') approvals.setSwitch('everything', true);
    if (waiting)
      approvals.answer(
        waiting.id,
        choice === 'AUTO' || choice === 'A' ? 'always' : choice === 'Y' ? 'allow' : 'decline',
      );
  });
  const server = createLocalMcpServer(new ProjectWorkspace(folder, recovery), approvals.request, { screen: window });
  const quit = () => {
    server.stop();
    window.close();
    terminal.close();
  };
  terminal.on('close', quit);
  process.on('SIGINT', quit);
  server.on('error', error => {
    console.error(portProblem(error));
    process.exitCode = 1;
    quit();
  });
  server.listen(port, '127.0.0.1', () => console.log(`Ready at http://localhost:${port}/sse`));
}

const [first, second] = process.argv.slice(2);
if (first === '--help') console.log('BotSailer.exe [project-folder]\nBotSailer.exe --console <project-folder>');
else if (first === '--console') runConsole(second);
else runWindow(first);
