import desktopPackage from './package.json' with { type: 'json' };
import { typescriptTools, runTypeScriptTool } from './tools/typescript-analysis.mjs';
import { discovery, runInspectionTool } from './tools/project-inspection.mjs';
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { z } from 'zod';
import { files, commandSchema } from './tools/workspace-files.mjs';
import { formatCommandStatus, startProjectCommand, terminateCommand } from './tools/command-runner.mjs';

function makeToolResponse(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

const operations = {
  ...files,
  ...discovery,
  ...typescriptTools,
  cancel_command: ['Stop the current approved job and its child processes.', { job_id: z.string().uuid() }],
  run_command: [
    'Run an allowed npm or Bun install, build, test, lint or typecheck task. Requires desktop approval. Check long jobs with command_status.',
    commandSchema,
  ],
};

export function createLocalMcpServer(project, requestDesktopApproval) {
  const sessions = new Map();
  let pending = false;
  let current;

  function registerSessionTools(transport, origin) {
    const mcp = new McpServer({ name: 'BotSailer', version: desktopPackage.version });
    const isSessionActive = () => sessions.has(transport.sessionId);
    for (const [name, [description, fields]] of Object.entries(operations)) {
      mcp.registerTool(name, { description, inputSchema: z.strictObject(fields) }, async (args, { signal, _meta }) => {
        if (pending) return makeToolResponse('Another request is awaiting approval. Retry separately.', true);
        if (
          current &&
          !current.finished &&
          !['cancel_command', 'search_files', 'read_file', 'list_files', 'git_changes', 'project_info'].includes(name)
        )
          return makeToolResponse('A project command is running. Wait for it to finish.', true);
        pending = true;
        try {
          const key = _meta?.['botsailer.app/automation'];
          const automation = typeof key === 'string' && /^[a-f0-9-]{36}$/.test(key) ? key : undefined;
          if (!(await requestDesktopApproval(name, args, origin, signal, transport.sessionId, automation)))
            return makeToolResponse('Declined or timed out on the desktop.', true);
          if (!isSessionActive() || signal.aborted) return makeToolResponse('Request cancelled.', true);
          if (name === 'run_command') {
            const job = { session: transport.sessionId };
            const result = startProjectCommand(job, project, args);
            if (job.child) current = job;
            return makeToolResponse(await result, job.failed);
          }
          if (name === 'cancel_command') {
            if (!current || current.finished || current.session !== transport.sessionId || current.id !== args.job_id)
              throw Error('No matching running job.');
            terminateCommand(current);
            return makeToolResponse('Stop requested. Check command_status.');
          }
          const result = Object.hasOwn(typescriptTools, name)
            ? runTypeScriptTool(project, name, args)
            : Object.hasOwn(discovery, name)
              ? runInspectionTool(project, name, args)
              : project.runFileTool(name, args);
          return makeToolResponse(result.length > 30000 ? result.slice(0, 30000) + '\n[Output truncated]' : result);
        } catch (error) {
          // Avoid revealing the absolute project path in ordinary filesystem errors.
          return makeToolResponse(error.code || error.message, true);
        } finally {
          pending = false;
        }
      });
    }
    mcp.registerTool(
      'command_status',
      {
        description: 'Read the latest approved command output in the same connection using the returned job_id.',
        inputSchema: z.strictObject({ job_id: z.string() }),
      },
      async ({ job_id }) => {
        if (!current || current.session !== transport.sessionId || current.id !== job_id)
          return makeToolResponse('No matching job in this session.', true);
        return makeToolResponse(formatCommandStatus(current), current.failed);
      },
    );
    let tasks = [];
    mcp.registerTool(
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
      !origin ||
      !/^(chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[a-f0-9-]{36})$/.test(origin)
    )
      return res.writeHead(403).end();
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, MCP-Protocol-Version, Last-Event-ID');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();

    try {
      if (req.method === 'GET' && req.url === '/sse') {
        if (sessions.size >= 8) return res.writeHead(429).end();
        const transport = new SSEServerTransport('/messages', res);
        const mcp = registerSessionTools(transport, origin);
        sessions.set(transport.sessionId, { transport, origin });
        const heartbeat = setInterval(() => res.write(': alive\n\n'), 15000);
        res.once('close', () => {
          clearInterval(heartbeat);
          sessions.delete(transport.sessionId);
        });
        await mcp.connect(transport);
        console.log('Connected', origin);
        return;
      }
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/messages') {
        const session = sessions.get(url.searchParams.get('sessionId'));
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
