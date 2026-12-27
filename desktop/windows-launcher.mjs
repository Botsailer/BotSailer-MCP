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

function requestDesktopApproval(name, args, origin, signal) {
  console.log('\n--------------------------------------------------');
  console.log('Request from', origin);
  console.log('Operation', name);
  for (const [key, value] of Object.entries(args)) console.log(' ', key, formatApprovalValue(value));
  if (name === 'run_command')
    console.log('Project and dependency scripts can run with your Windows account permissions.');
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
    const answer = line => finish(line.trim().toLowerCase() === 'y');
    const deny = () => finish(false);
    const timeout = setTimeout(deny, 22000);
    terminal.once('line', answer);
    terminal.once('close', deny);
    signal.addEventListener('abort', deny, { once: true });
    console.log('Type Y and press Enter within 22 seconds to allow. Enter alone declines.');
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
