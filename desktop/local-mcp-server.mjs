import desktopPackage from './package.json' with { type: 'json' };
import { typescriptTools, runTypeScriptTool } from './tools/typescript-analysis.mjs';
import { discovery, runInspectionTool } from './tools/project-inspection.mjs';
import { gitTools, planRestore, runGitTool } from './tools/git-tools.mjs';
import { githubTools, runGitHubTool } from './tools/github-actions.mjs';
import { skillTools, runSkillTool } from './tools/skills.mjs';
import { httpTools, sendHttpRequest } from './tools/http-request.mjs';
import { runScreenTool, screenTools } from './tools/screen.mjs';
import { mediaTools, runMediaTool } from './tools/media.mjs';
import { memoryTools, runMemoryTool } from './tools/memory.mjs';
import { onlineTools, runOnlineTool } from './tools/online-data.mjs';
import { pythonTools, startPython } from './tools/python.mjs';
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { z } from 'zod';
import { files, commandSchema } from './tools/workspace-files.mjs';
import {
  formatCommandStatus,
  startProjectCommand,
  startTerminalCommand,
  stopCommand,
  terminalTools,
  terminateCommand,
} from './tools/command-runner.mjs';

function makeToolResponse(result, isError = false) {
  const { text, images = [], ...details } = typeof result === 'string' ? { text: result } : result;
  // The extension reads _meta to show what changed and to offer Undo.
  const _meta = Object.keys(details).length ? { 'botsailer.app/files': details } : undefined;
  const pictures = images.map(image => ({ type: 'image', ...image }));
  return { content: [{ type: 'text', text }, ...pictures], isError, ...(_meta && { _meta }) };
}

const systemErrors = {
  ENOENT: 'Not found.',
  EEXIST: 'It already exists.',
  EPERM: 'Windows refused access. Another program may be using it.',
  EACCES: 'Windows refused access. Another program may be using it.',
  EBUSY: 'Another program is using it. Retry shortly.',
  ENOSPC: 'The disk is full.',
  ENOTDIR: 'Part of the path is a file, not a folder.',
  EISDIR: 'That is a folder.',
};
// Avoid revealing the absolute project path in ordinary filesystem errors.
function describeError(project, error, args) {
  const text = systemErrors[error.code];
  if (!text) return error.code && /[a-z]:\\/i.test(error.message) ? error.code : error.message;
  if (error.code !== 'ENOENT' || typeof args.path !== 'string') return error.code + ': ' + text;
  let similar = [];
  try {
    similar = project.suggestPaths(args.path);
  } catch {
    // Only a hint.
  }
  return (
    'ENOENT: ' + args.path + ' was not found.' + (similar.length ? ' Did you mean ' + similar.join(' or ') + '?' : '')
  );
}

const operations = {
  ...files,
  ...discovery,
  ...gitTools,
  ...githubTools,
  ...typescriptTools,
  ...skillTools,
  ...httpTools,
  ...screenTools,
  ...terminalTools,
  ...pythonTools,
  ...mediaTools,
  ...onlineTools,
  ...memoryTools,
  cancel_command: [
    'Stop a started command and every program it started, including one it left running in the background.',
    { job_id: z.string().uuid() },
  ],
  run_command: [
    'Run an allowed npm or Bun install, build, test, lint or typecheck task. Requires desktop approval. Check long jobs with command_status.',
    commandSchema,
  ],
};

// The extension gives up on a tool call after 30 seconds, including the time taken to approve it.
const callBudgetMs = 28000;

// Safe while a project build or install is changing files.
const allowedDuringProjectCommand = new Set([
  'cancel_command',
  'search_files',
  'read_file',
  'file_info',
  'list_files',
  'git_changes',
  'github_actions',
  'project_info',
  'list_skills',
  'use_skill',
  'http_request',
  ...Object.keys({ ...screenTools, ...onlineTools, ...memoryTools }),
  'view_media',
  'read_image_text',
]);

// Chromium omits Origin on GET requests from an extension that has access to the site (such as "all sites").
// Pages cannot forge Sec-Fetch headers: their requests are same-origin, same-site or cross-site, and tabs navigate.
const isExtensionGet = req =>
  req.method === 'GET' &&
  req.url === '/sse' &&
  req.headers.origin === undefined &&
  req.headers['sec-fetch-site'] === 'none' &&
  req.headers['sec-fetch-mode'] === 'cors';

// Show which files a request touches when its arguments do not say.
function describeRequest(project, name, args) {
  if (name === 'undo_changes') return { files: project.recoveryPaths(args.recovery_ids), ...args };
  if (name === 'git_restore') return { files: planRestore(project, args).restore.map(file => file.path), ...args };
  return args;
}

/** screen runs the screen tools. onConnections and onResult keep the window up to date. */
export function createLocalMcpServer(
  project,
  requestDesktopApproval,
  { screen, onConnections, onResult, onActivity, allowsAnyPath } = {},
) {
  const sessions = new Map();
  let queue = Promise.resolve();
  let activeTool;
  let current;
  // Older commands stay reachable, because they may have left a program running.
  const jobs = new Map();

  // One call at a time. A second call waits its turn instead of failing. Returns null if there is no time left.
  async function takeTurn(signal, waitMs) {
    const previous = queue;
    let release;
    queue = new Promise(resolve => (release = resolve));
    const ready = await new Promise(resolve => {
      const timer = setTimeout(resolve, waitMs, false);
      const finish = value => {
        clearTimeout(timer);
        resolve(value);
      };
      previous.then(() => finish(true));
      signal.addEventListener('abort', () => finish(false), { once: true });
    });
    if (ready && !signal.aborted) return release;
    void previous.then(release);
    return null;
  }

  function registerSessionTools(transport) {
    const mcp = new McpServer({ name: 'BotSailer', version: desktopPackage.version });
    // Keep the request and its actual response together, including calls that skip the approval queue.
    function register(name, schema, run) {
      mcp.registerTool(name, schema, async (args, context) => {
        const finish = onActivity?.(name, args);
        try {
          let decision;
          const response = await run(args, context, reason => {
            decision = reason;
          });
          finish?.(response, decision);
          return response;
        } catch (error) {
          finish?.(makeToolResponse(error.message, true));
          throw error;
        }
      });
    }
    const isSessionActive = () => sessions.has(transport.sessionId);
    const findOwnJob = id => {
      const job = jobs.get(id);
      return job?.owner === sessions.get(transport.sessionId)?.origin ? job : undefined;
    };
    for (const [name, [description, fields]] of Object.entries(operations)) {
      register(
        name,
        { description, inputSchema: z.strictObject(fields) },
        async (args, { signal, _meta }, onDecline) => {
          const started = Date.now();
          const remaining = () => callBudgetMs - (Date.now() - started);
          const release = await takeTurn(signal, callBudgetMs - 6000);
          if (!release) {
            if (signal.aborted) return makeToolResponse('Request cancelled while queued.', true);
            const busy = activeTool ? ` ${activeTool.name} is ${activeTool.phase}.` : '';
            return makeToolResponse(`Not run: desktop queue timed out after 22 seconds.${busy}`, true);
          }
          activeTool = { name, phase: 'waiting for desktop approval' };
          let approved = false;
          const run = async () => {
            const startsCommand = ['run_command', 'run_terminal', 'run_python'].includes(name);
            // Terminal commands can be long-lived servers, so they only block starting another command.
            if (
              current &&
              !current.finished &&
              (startsCommand || (!current.terminal && !allowedDuringProjectCommand.has(name)))
            )
              return makeToolResponse(
                'A command is still running. Use command_status or cancel_command with job_id ' +
                  current.id +
                  '\nIt was started with: ' +
                  current.command.slice(0, 200),
                true,
              );
            const key = _meta?.['botsailer.app/automation'];
            const automation = typeof key === 'string' && /^[a-f0-9-]{36}$/.test(key) ? key : undefined;
            if (
              // Stopping your own command needs no approval.
              name !== 'cancel_command' &&
              !(await requestDesktopApproval(
                name,
                describeRequest(project, name, args),
                sessions.get(transport.sessionId)?.origin,
                signal,
                transport.sessionId,
                automation,
                onDecline,
              ))
            )
              return makeToolResponse('Declined or timed out on the desktop.', true);
            approved = name !== 'cancel_command';
            activeTool.phase = 'running';
            if (!isSessionActive() || signal.aborted) return makeToolResponse('Request cancelled.', true);
            const workspace =
              (Object.hasOwn(files, name) || Object.hasOwn(mediaTools, name) || Object.hasOwn(discovery, name)) &&
              allowsAnyPath?.(sessions.get(transport.sessionId)?.origin, automation)
                ? project.withDriveAccess()
                : project;
            if (name === 'http_request') return makeToolResponse(await sendHttpRequest(args, signal, remaining()));
            if (Object.hasOwn(screenTools, name)) return await runScreenTool(screen, name, args, signal, remaining());
            if (Object.hasOwn(mediaTools, name))
              return makeToolResponse(await runMediaTool(screen, workspace, name, args, signal, remaining()));
            if (Object.hasOwn(onlineTools, name))
              return makeToolResponse(await runOnlineTool(name, args, signal, remaining()));
            if (name === 'memory') return makeToolResponse(runMemoryTool(args));
            if (name === 'github_actions')
              return makeToolResponse(await runGitHubTool(project, args, signal, remaining()));
            if (startsCommand) {
              // The browser can reconnect while a command runs, so the extension owns the job, not the connection.
              const job = { owner: sessions.get(transport.sessionId).origin, terminal: name !== 'run_command' };
              const waitMs = Math.max(1000, remaining() - 1000);
              const result =
                name === 'run_python'
                  ? startPython(job, project, args, Math.min(20000, waitMs))
                  : job.terminal
                    ? startTerminalCommand(job, project, args, Math.min(10000, waitMs))
                    : startProjectCommand(job, project, args);
              if (job.child) {
                current = job;
                jobs.set(job.id, job);
                if (jobs.size > 20) jobs.delete(jobs.keys().next().value);
              }
              signal.addEventListener('abort', () => void stopCommand(job), { once: true });
              const text = await result;
              return makeToolResponse({ text, images: job.images }, job.failed);
            }
            if (name === 'cancel_command') {
              const job = findOwnJob(args.job_id);
              if (!job) throw Error('No matching job.');
              const { text, failed } = await stopCommand(job);
              return makeToolResponse(text, failed);
            }
            const result = Object.hasOwn(typescriptTools, name)
              ? runTypeScriptTool(project, name, args)
              : Object.hasOwn(discovery, name)
                ? runInspectionTool(workspace, name, args)
                : Object.hasOwn(skillTools, name)
                  ? runSkillTool(project, name, args)
                  : Object.hasOwn(gitTools, name)
                    ? runGitTool(project, name, args)
                    : workspace.runFileTool(name, args);
            return makeToolResponse(
              typeof result === 'string' && result.length > 30000
                ? result.slice(0, 30000) + '\n[Output truncated]'
                : result,
            );
          };
          try {
            const response = await run().catch(error => makeToolResponse(describeError(project, error, args), true));
            if (approved) onResult?.(name, !response.isError);
            return response;
          } finally {
            activeTool = undefined;
            release();
          }
        },
      );
    }
    register(
      'command_status',
      {
        description: 'Read the latest output of a started command using its job_id.',
        inputSchema: z.strictObject({ job_id: z.string() }),
      },
      async ({ job_id }) => {
        const job = findOwnJob(job_id);
        if (!job) return makeToolResponse('No matching job.', true);
        return makeToolResponse({ text: formatCommandStatus(job), images: job.images }, job.failed);
      },
    );
    let tasks = [];
    register(
      'task_list',
      {
        description: 'Read the session checklist or replace it with a new ordered list. Does not modify files.',
        inputSchema: z.strictObject({
          items: z
            .array(
              z.strictObject({ title: z.string().min(1).max(240), status: z.enum(['pending', 'in_progress', 'done']) }),
            )
            .max(50)
            .optional(),
        }),
      },
      async ({ items }) => {
        if (items) tasks = items;
        return makeToolResponse(JSON.stringify(tasks));
      },
    );
    return mcp;
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const port = req.socket.localPort;
    if (
      !['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host) ||
      (!/^(chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[a-f0-9-]{36})$/.test(origin) && !isExtensionGet(req))
    )
      return res.writeHead(403).end();
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, MCP-Protocol-Version, Last-Event-ID');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();

    try {
      if (req.method === 'GET' && req.url === '/sse') {
        if (sessions.size >= 8) return res.writeHead(429).end();
        const transport = new SSEServerTransport('/messages', res);
        const mcp = registerSessionTools(transport);
        sessions.set(transport.sessionId, { transport, origin });
        onConnections?.(sessions.size);
        const heartbeat = setInterval(() => res.write(': alive\n\n'), 15000);
        res.once('close', () => {
          clearInterval(heartbeat);
          sessions.delete(transport.sessionId);
          onConnections?.(sessions.size);
        });
        await mcp.connect(transport);
        if (origin) console.log('Connected', origin);
        return;
      }
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/messages') {
        const session = sessions.get(url.searchParams.get('sessionId'));
        if (session && !session.origin) {
          // Only the extension that opened the stream knows the session ID. Its POST requests carry Origin.
          session.origin = origin;
          console.log('Connected', origin);
        }
        if (!session || session.origin !== origin) return res.writeHead(403).end();
        return await session.transport.handlePostMessage(req, res);
      }
      res.writeHead(404).end();
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  server.stop = () => {
    terminateCommand(current);
    server.close();
    server.closeAllConnections();
  };
  return server;
}
