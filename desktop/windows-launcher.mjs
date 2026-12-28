import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ProjectWorkspace } from './tools/workspace-files.mjs';
import { createLocalMcpServer } from './local-mcp-server.mjs';

const terminal = createInterface({ input: process.stdin, output: process.stdout });
let server;
let closing = false;

function stopDesktopHelper() {
  if (closing) return;
  closing = true;
  server?.stop();
  terminal.close();
}
terminal.on('SIGINT', stopDesktopHelper);
terminal.on('close', stopDesktopHelper);
process.on('SIGTERM', stopDesktopHelper);
process.on('SIGINT', stopDesktopHelper);

function chooseProjectFolder() {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(
    powershell,
    [
      '-NoLogo',
      '-NoProfile',
      '-STA',
      '-Command',
      [
        '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
        'Add-Type -AssemblyName System.Windows.Forms',
        '$picker = New-Object System.Windows.Forms.FolderBrowserDialog',
        '$picker.Description = "Choose a project for BotSailer"',
        '$picker.ShowNewFolderButton = $false',
        'if ($picker.ShowDialog() -eq "OK") { [Console]::WriteLine($picker.SelectedPath) }',
      ].join('; '),
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  if (result.status !== 0) throw Error('Could not open the picker. Drag a project folder onto this EXE instead.');
  return result.stdout.trim();
}

const formatApprovalValue = value =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );

// The extension shares one MCP connection across tabs. Require both the live
// connection and the isolated chat's per-activation identifier for hands-free calls.
let grant;
// "Allow all" is broader: every chat in one extension. It is tied to the extension ID, not the
// connection, because the browser reconnects whenever it restarts the extension's worker.
let trustedExtension;
terminal.on('line', line => {
  if (line.trim().toUpperCase() === 'MANUAL') {
    grant = undefined;
    trustedExtension = undefined;
    console.log('Manual approval restored for future requests.');
  }
});

function requestDesktopApproval(name, args, origin, signal, session, automation) {
  if (signal.aborted) return false;
  if (automation && grant?.session === session && grant.automation === automation) {
    console.log('Autonomous request', name, 'from', origin);
    return true;
  }
  if (origin && trustedExtension === origin) {
    const shown = formatApprovalValue(args);
    console.log('Allowed', name, shown.length > 400 ? shown.slice(0, 400) + '…' : shown);
    return true;
  }
  console.log('\n--------------------------------------------------');
  console.log('Request from', origin);
  console.log('Operation', name);
  for (const [key, value] of Object.entries(args)) console.log(' ', key, formatApprovalValue(value));
  if (name === 'run_command')
    console.log('Project and dependency scripts can run with your Windows account permissions.');
  if (name === 'run_terminal')
    console.log('Runs with your Windows account permissions and can change anything on this PC, not only the project.');
  if (name === 'http_request')
    console.log('Sent from this PC. It can reach local services and carry the shown headers.');
  if (name === 'delete_file') console.log('The original will be removed after a recovery copy is saved.');
  console.log('Results can be sent to the AI chat. Review before allowing.');
  return new Promise(resolve => {
    const finish = value => {
      clearTimeout(timeout);
      terminal.removeListener('line', answer);
      terminal.removeListener('close', deny);
      signal.removeEventListener('abort', deny);
      console.log(value ? 'Approved.' : 'Declined.');
      resolve(value);
    };
    const answer = line => {
      const choice = line.trim().toUpperCase();
      if (choice === 'AUTO' && automation && !signal.aborted) {
        grant = { session, automation };
        console.log('Autonomous access enabled for this chat and connection. Type MANUAL to revoke.');
        finish(true);
      } else if ((choice === 'A' || choice === 'ALL') && origin && !signal.aborted) {
        trustedExtension = origin;
        console.log('All requests from this extension are now allowed. Type MANUAL and press Enter to stop.');
        finish(true);
      } else finish(choice === 'Y');
    };
    const deny = () => finish(false);
    const timeout = setTimeout(deny, 22000);
    terminal.once('line', answer);
    terminal.once('close', deny);
    signal.addEventListener('abort', deny, { once: true });
    if (automation) {
      console.log('AUTO + Enter trusts this chat on this connection for ALL enabled tools.');
      console.log('This allows file edits, deletion, web requests and ANY terminal command on this PC.');
      console.log('Output may be shared with the AI. Type MANUAL to revoke or Ctrl+C to quit.');
    }
    console.log('  Y + Enter  Allow this request');
    console.log('  A + Enter  Allow ALL requests from every chat in this extension, until you type MANUAL or close');
    console.log(
      '             this window. Includes edits, deletion, web requests and ANY terminal command on this PC.',
    );
    console.log('  Enter      Decline');
    console.log('Answer within 22 seconds.');
  });
}

function showStartupError(error) {
  console.error(
    error.code === 'EADDRINUSE' ? 'Port 3006 is busy. Close the previous helper or MCP proxy first.' : error.message,
  );
  console.log('Press Enter to exit.');
  terminal.once('line', stopDesktopHelper);
}

try {
  console.log('BotSailer  |  Windows');
  if (process.argv[2] === '--help') {
    console.log('BotSailer.exe [project-folder]\nOmit the folder to open the folder picker.');
    stopDesktopHelper();
  } else {
    const folder = process.argv[2] || chooseProjectFolder();
    if (!folder) stopDesktopHelper();
    else {
      const recovery = path.join(process.env.LOCALAPPDATA, 'BotSailer', 'Recovery');
      const project = new ProjectWorkspace(folder, recovery);
      server = createLocalMcpServer(project, requestDesktopApproval);
      server.on('error', showStartupError);
      server.listen(3006, '127.0.0.1', () => {
        console.log('Project  ', project.root);
        console.log('Recovery ', recovery);
        console.log('Ready at http://localhost:3006/sse');
        console.log('Open the BotSailer extension. Leave this window open for approvals.');
        console.log('Press Ctrl+C to stop. Only approve commands in projects you trust.');
      });
    }
  }
} catch (error) {
  showStartupError(error);
}
