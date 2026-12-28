import { execFile } from 'node:child_process';
import { z } from 'zod';
import desktopPackage from '../package.json' with { type: 'json' };
import { locateExecutable } from './executables.mjs';
import { gitAt } from './git-tools.mjs';

const id = z.number().int().positive().optional();
export const githubTools = {
  github_actions: [
    'Check GitHub Actions for this project. runs lists recent runs. run shows the jobs, failed steps and error messages of one run. log reads the log of a job around its errors. Read-only. Logs and private repositories need a GITHUB_TOKEN on this PC.',
    {
      view: z.enum(['runs', 'run', 'log']),
      run_id: id.describe('For run and log. Default is the latest run.'),
      job_id: id.describe('For log. Default is the first failed job of the run.'),
      branch: z.string().min(1).max(200).optional().describe('Only runs of this branch.'),
      repo: z
        .string()
        .regex(/^[\w.-]+\/[\w.-]+$/)
        .optional()
        .describe('owner/name. Default is the origin remote of the project.'),
      lines: z.number().int().min(10).max(400).optional().describe('Log lines to return. Default 120.'),
    },
  ],
};

const api = 'https://api.github.com';
const logLimit = 4_000_000;

function findRepository(project) {
  let remote = '';
  try {
    remote = gitAt(project)(['remote', 'get-url', 'origin']).trim();
  } catch {
    // Reported below.
  }
  // A remote can contain a password. Never repeat it in an error.
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|(?:[^@/]+@)?)github\.com(?::\d+)?[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      remote,
    );
  if (!match) throw Error('The origin remote is not on github.com. Pass repo as owner/name.');
  return match[1] + '/' + match[2];
}

// Only a token that was set up for this purpose. The password Git uses to push is left alone.
const findToken = () =>
  new Promise(resolve => {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (token) return resolve(token);
    let file;
    try {
      file = locateExecutable(['gh.exe', 'gh']);
    } catch {
      return resolve();
    }
    execFile(file, ['auth', 'token', '--hostname', 'github.com'], { windowsHide: true, timeout: 3000 }, (error, out) =>
      resolve(error ? undefined : out.trim() || undefined),
    );
  });

const tokenHelp =
  'Set the environment variable GITHUB_TOKEN to a token with read access to Actions, then restart BotSailer.';

async function connect(signal, availableMs, { request = fetch, token }) {
  token ??= await findToken();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1000, availableMs))]);
  const get = async url => {
    let response;
    try {
      response = await request(api + url, {
        signal: deadline,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'BotSailer/' + desktopPackage.version,
          ...(token && { Authorization: 'Bearer ' + token }),
        },
      });
    } catch (error) {
      if (deadline.aborted) throw Error('GitHub did not answer in time.');
      throw Error('Could not reach GitHub. ' + (error.cause?.code ?? error.message));
    }
    if (response.ok) return response;
    await response.body?.cancel();
    const { status, headers } = response;
    if (status === 401) throw Error('GitHub rejected the token. It may have expired.');
    if (headers.get('x-ratelimit-remaining') === '0') {
      const minutes = Math.max(1, Math.ceil((headers.get('x-ratelimit-reset') * 1000 - Date.now()) / 60000));
      throw Error(
        'GitHub request limit reached. Try again in ' + minutes + ' minutes.' + (token ? '' : ' ' + tokenHelp),
      );
    }
    if (status === 403 || status === 404)
      throw Error(token ? 'Not found, or the token has no access to it.' : 'Not found, or private. ' + tokenHelp);
    if (status === 410) throw Error('GitHub has already deleted this log.');
    throw Error('GitHub answered with status ' + status + '.');
  };
  return { get, json: async url => (await get(url)).json(), hasToken: !!token };
}

const outcome = item => item.conclusion ?? item.status;
const isFailure = item => ['failure', 'timed_out', 'startup_failure'].includes(item.conclusion);
const describeRun = run =>
  [
    run.id,
    outcome(run),
    run.name + ' #' + run.run_number,
    run.head_branch + '@' + run.head_sha.slice(0, 8),
    run.event,
    run.created_at,
    JSON.stringify(run.display_title.slice(0, 120)),
  ].join('  ');

async function describeJob(json, repo, job, withErrors) {
  const out = [job.id + '  ' + outcome(job) + '  ' + job.name];
  const steps = job.steps ?? [];
  out.push(...steps.filter(isFailure).map(step => '  Failed step ' + step.number + ': ' + step.name));
  out.push(
    ...steps.filter(s => s.status === 'in_progress').map(step => '  Running step ' + step.number + ': ' + step.name),
  );
  if (!withErrors) return out.join('\n');
  // Annotations hold the error messages, and are public when the log is not.
  const notes = await json('/repos/' + repo + '/check-runs/' + job.id + '/annotations?per_page=30').catch(() => []);
  for (const note of notes.filter(note => note.annotation_level === 'failure')) {
    const place = note.path && note.path !== '.github' ? note.path + ':' + note.start_line + ' ' : '';
    out.push('  Error: ' + place + note.message.slice(0, 1000));
  }
  return out.join('\n');
}

/** Keeps the lines that lead up to the last error, because clean-up steps come after it. */
export function pickLogLines(log, count = 120) {
  const lines = log
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    // eslint-disable-next-line no-control-regex
    .map(line => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/\x1b\[[\d;]*m/g, ''));
  if (!lines.at(-1)) lines.pop();
  const lastError = lines.findLastIndex(line => line.startsWith('##[error]'));
  const end = lastError < 0 ? lines.length : Math.min(lines.length, lastError + 4);
  let start = Math.max(0, end - count);
  let size = 0;
  for (let i = end - 1; i >= start; i--) {
    size += Math.min(lines[i].length, 1000) + 1;
    if (size > 28000) start = i + 1;
  }
  const shown = lines.slice(start, end).map(line => (line.length > 1000 ? line.slice(0, 1000) + '…' : line));
  return 'Lines ' + (start + 1) + '-' + end + ' of ' + lines.length + '\n' + shown.join('\n');
}

async function readEnd(response) {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of response.body) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > logLimit * 2) text = text.slice(-logLimit);
  }
  return text;
}

export async function runGitHubTool(project, args, signal, availableMs, options = {}) {
  const repo = args.repo ?? findRepository(project);
  const { get, json, hasToken } = await connect(signal, availableMs, options);
  const base = '/repos/' + repo + '/actions/';
  const listRuns = async count => {
    const branch = args.branch ? '&branch=' + encodeURIComponent(args.branch) : '';
    const { workflow_runs: runs } = await json(base + 'runs?per_page=' + count + branch);
    if (!runs.length) throw Error('No workflow runs in ' + repo + (args.branch ? ' on ' + args.branch : '') + '.');
    return runs;
  };
  if (args.view === 'runs') return repo + '\n' + (await listRuns(12)).map(describeRun).join('\n');

  let jobId = args.view === 'log' ? args.job_id : undefined;
  if (!jobId) {
    const run = args.run_id ? await json(base + 'runs/' + args.run_id) : (await listRuns(1))[0];
    const { jobs } = await json(base + 'runs/' + run.id + '/jobs?per_page=100');
    if (args.view === 'run') {
      const failed = new Set(jobs.filter(isFailure).slice(0, 8));
      const rows = await Promise.all(jobs.map(job => describeJob(json, repo, job, failed.has(job))));
      const hint = failed.size && hasToken ? '\nRead more with view log and the job ID at the start of a line.' : '';
      return describeRun(run) + '\n' + run.html_url + '\n\nJobs\n' + (rows.join('\n') || 'None yet.') + hint;
    }
    const job = jobs.find(isFailure);
    if (!job) throw Error('No failed job in run ' + run.id + '. Pass job_id to read another log.');
    jobId = job.id;
  }
  // GitHub refuses logs without a token, even for public repositories.
  if (!hasToken) throw Error('GitHub shows logs only with a token. View run lists the error messages. ' + tokenHelp);
  return 'Job ' + jobId + '\n' + pickLogLines(await readEnd(await get(base + 'jobs/' + jobId + '/logs')), args.lines);
}
