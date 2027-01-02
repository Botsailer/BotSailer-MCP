# BotSailer

**1.3.1** · **botsailer** · 31 December 2026 · [MIT](LICENSE)

BotSailer lets an AI chat search the web, work on a project, run commands and, if you allow it, see and control your screen. It works with [Venice Agent](https://venice.ai/chat/agent), [Venice Classic](https://venice.ai/chat/classic), [DeepSeek](https://chat.deepseek.com/) and [other supported chats](chrome-extension/manifest.ts).

| What you want to do | What you need |
| --- | --- |
| Search Bing or read a tab | The browser extension and permission for the site |
| Read files, edit code or check TSX | The extension and the Windows helper |
| Build, install packages or run tests | The helper and the corresponding npm or Bun installation |
| Use the AI skills installed on your PC | The extension and the Windows helper |
| Send HTTP requests or run terminal commands | The extension and the Windows helper |
| Let the AI see your screen, click and type | The extension and the Windows helper |
| Run Python and make Excel, Word, PDF or ZIP files | The helper and Python 3.9 or newer |
| Check pictures and videos, read text in photos and scans | The extension and the Windows helper |
| Get market prices and news, keep notes across chats | The extension and the Windows helper |
| Review local Git changes | The helper, Git on PATH and a repository selected as the project |

## Quick start

1. Download `BotSailer.exe` from the [latest release](https://github.com/Botsailer/BotSailer-MCP/releases/latest) or [build it from source](#build-from-source), and open it. It needs no installation and includes the browser extension.
2. Choose a project folder you trust. You can also drag a folder onto the EXE.
3. Follow **Add BotSailer to your browser** in the window. It opens Brave, Chrome or Edge and copies what you need to paste:
   1. Paste the copied address and press **Enter**.
   2. Turn on **Developer mode** and leave it on. Browsers disable the extension without it.
   3. Choose **Load unpacked**, press **Copy folder** in BotSailer, and paste the folder. If you already had BotSailer there from another folder, remove that copy first.
4. Reload your open AI chats. The window shows **Browser connected**, and **Computer** in the chat sidebar shows 37 tools.
5. For search, open the extension's **Settings → Allow Bing for web search** and approve access to `www.bing.com`. Leave **Your AI can read tabs** enabled. General tab control is optional.
6. Start a new chat with BotSailer instructions enabled.

Browsers do not let a program add an extension by itself, so step 3 cannot be a single click. The EXE keeps the extension in `%LOCALAPPDATA%\BotSailer\Extension` and updates it there.

To select the project directly in PowerShell or CMD:

```powershell
.\BotSailer.exe "C:\Projects\My App"
```

The unsigned Windows helper includes Node and TypeScript 5.9.3. It starts a local MCP server at `http://localhost:3006/sse`. Close its window to stop it.

## Updates

- **BotSailer.exe** checks GitHub for a new release when it opens and every 6 hours. **Update and restart** downloads it, compares it with the release's SHA-256 checksum, replaces the EXE and opens the new version. The extension it installed is updated with it.
- **The extension** checks its own version every 6 hours while the browser is open, and when you choose **Check for updates** in its Settings. The toolbar icon shows **new** when there is an update. After BotSailer.exe has replaced its files, it restarts by itself once no AI chat is open. Otherwise choose **Restart extension** in Settings and reload your chats.

These checks ask `api.github.com` for the latest release. They send no information about you or your projects.

## Run without asking

BotSailer asks before every action on your PC. The request shows the tool and its arguments in the BotSailer window. Choose **Allow**, **Decline** or **Always** within 22 seconds. Without an answer it is declined.

To approve ahead of time, turn on a switch in the window before you send your prompt:

| Switch | What runs without asking |
| --- | --- |
| **Autonomous chats** | Files, commands and web requests from chats where you turned on [Autonomous](#autonomous) |
| **All chats** | The same, from every chat in that browser |
| **See the screen** | Also screenshots and the text in open windows, for the chats above |
| **Use the mouse and keyboard** | Also clicking and typing in any app, for the chats above. Turns on **See the screen** too, because each action can return a picture |

The approval switches are off each time BotSailer opens, and when you choose another project. They belong to one browser extension. A different one has to ask first. **Reset approvals** or **Ctrl+Alt+Backspace** turns them off, declines a waiting request and stops the mouse and keyboard at once.

**Run as administrator** restarts the Windows EXE for one session through Windows User Account Control. Switching permissions stops current work and resets approvals, even if you cancel the Windows prompt. Approved commands inherit administrator rights. Turn the administrator switch off to reopen through Windows Explorer. Changing projects and turning off approvals leave the Windows privilege level unchanged.

**A switch covers terminal commands, deletion and HTTP requests.** Use it only while you trust the content of the chats it covers. Text in a web page or file can contain hidden instructions for the AI.

## Autonomous

Autonomous lets the AI work through a task by itself. It runs new tool calls, adds the results and sends them back. It works the same on every supported chat site.

1. Open a trusted chat, press the BotSailer button beside the message field, turn on **Autonomous** and confirm. This covers Bing searches and permitted browser actions. Browser permissions, disabled tools and blocked sites still apply.
2. In the BotSailer window, turn on **Autonomous chats** if files and commands should not ask either.
3. BotSailer waits until the AI has finished its reply, then sends the results. A call to a disabled or unknown tool returns an error to the AI, so the work continues. Calls from before you turned it on do not run by themselves.
4. It opens tabs behind the chat. A tab it opened closes once the AI has read it. Tabs stay open if you opened them, switched to them yourself, or the AI clicked or typed in them.
5. You can switch to another tab or window while it works. Keep the chat tab open.

Click a desktop **Activity** row to inspect the full tool request and returned response, including errors. Use **Show command and text output** to read multiline commands directly. The last 100 calls stay in memory and may contain sensitive data. **Clear** removes the list and details without stopping running commands or deleting recovery copies.

Autonomous ends when you turn it off, open another chat or reload the page. In Venice, a draft or an unsent upload holds the results until you clear or send it, the bar above the message box says what it waits for, and **Send as file** puts the results into one text attachment.

**Auto mode** in the same menu is the milder choice. It runs and sends results too, but still asks for each Bing search and follows your browser action preferences. Your selection persists for the site.

If you opened BotSailer after the chat, ask “Use tool_lookup with query * to refresh the list of connected tools.”

## Try it in chat

> Use web_search to find the official TypeScript JSX handbook. Give me the source links.

> Check src/App.tsx for type errors. Show me the offending lines and preview the smallest fix. Wait for me to review it.

> Take a screenshot of the Calculator window and tell me what it shows.

> Run npm run build and report the exit code. If the job is still running, use command_status to check it.

## How it works

The chat adapter adds tool instructions to the conversation and detects structured calls in the assistant's replies. The extension displays each call as a card and routes it to the browser or to the selected MCP server.

- **Browser** operations run in the extension. The extension checks site permissions and the blocked-site list before reading a page.
- **Desktop** operations go through the Windows helper. It checks project paths and handles local approvals. A remote or third-party MCP server may use different rules.
- **Results** return to the card. Review the content before submitting it to your AI provider, especially if you enable automatic insertion or submission. Files, command output and search snippets can contain sensitive or misleading information.

## Web search

`web_search` accepts `query` and an optional `limit` from 1 to 10 (default 5). Each search requires a click on the card unless you enabled Autonomous in this chat. The extension sends the query to Bing in a new background tab using the browser language and region when available. It extracts ranked titles, URLs and snippets and leaves the results open. In Autonomous the tab closes after a successful search and stays open if Bing needs your attention. No API key is required. Search quality varies. Consent screens, challenges, redirects or changes in page layout can prevent extraction. Never include secrets in a search query. Verify sources before acting on them.

Browser tools can also list permitted tabs, read text or a selection, inspect controls and wait for page changes. Optional tab control adds open, navigate, focus, close and interact actions. Additional sites require permission.

## Stop, undo and progress

- **Stop** appears on a running card and in the bar above the message box. It ends the call, including a waiting desktop approval or a command that has just started. The AI is told that you stopped it. An action that already happened is not reversed.
- **Stop command** appears on the result of a command that keeps running, such as a dev server.
- **Undo** on a result card takes back the file changes of that call.
- The bar above the message box counts changed files, added and removed lines, tool calls and failures. Select it to list the files. **Undo last** takes back the latest change and **Revert all** takes back every change in this chat. A file you edited since is kept as it is.

The bar and its buttons last until you reload the page or open another chat. After that, ask the AI to undo a change by its recovery ID. Changes made by terminal commands are not tracked.

If a call arrives broken or cut off, nothing runs and the AI gets the reason, so it can send the call again.

## Desktop tools

| Task | Tool and behavior |
| --- | --- |
| Explore | `project_info` lists package scripts and dependencies. `list_files` lists a folder, or a tree with `depth`. `search_files` finds text, regular expressions or file names, with `glob`, `exclude`, `context` and `files_only`. It skips files ignored by Git. `file_info` returns size, encoding, line count, line endings, indentation and dates without reading the file into the chat. |
| Read | `read_file` accepts one-based inclusive line ranges, numbered output or a character offset. |
| Create and organize | `create_directory` creates nested folders. `create_file` adds missing folders and replaces a file only with `overwrite`. `move_file` refuses overwrites. |
| Edit | `edit_file` replaces text or lines, inserts, deletes, and takes multi-file batches and `preview`. It ignores differences in indentation, returns the changed lines, and stops with the matching line numbers instead of guessing. |
| Recover | `delete_file` removes one regular file. `undo_changes` takes back edits, new files, moves and deletions by recovery ID, and stops if a file changed since. `restore_file` puts a saved copy back regardless. |
| Restore from Git | `git_restore` puts files or folders back to the last commit or an older one. It backs up each file first, so Undo takes it back, and it never changes commits, branches or staged changes. |
| GitHub Actions | `github_actions` lists runs, shows failed steps with their error messages, and reads job logs. Logs and private repositories need a token, see below. |
| Check code | `check_types` reports file, line, column and TypeScript diagnostic code for TS, TSX, JS and JSX. `inspect_symbol` provides outline, search, hover, definitions, references and implementations. |
| Review | `git_changes` returns status, diff, staged changes, recent history or one commit at a Git root, and compares the files with any commit. `notebook` lists Jupyter cells, reads text output or replaces a cell source and clears its outputs. |
| Run tasks | `run_command` starts a supported npm or Bun task. `run_terminal` runs any command. `command_status` and `cancel_command` take the returned `job_id`. A program that a command leaves in the background does not block the next command, and `cancel_command` stops it too. |
| Send requests | `http_request` sends any method, headers and body to a web or local address and returns the status, headers and body. |
| See the screen | `take_screenshot` attaches a picture of a monitor, one window or an enlarged part to the chat, together with the controls and text of the window, their positions, open menus and the titles of your other windows. `read_window` returns the text and controls of a window. `list_windows` lists open windows. |
| Control the PC | `control_computer` clicks, drags, scrolls, types and presses keys, up to 40 steps in one call. It finds controls by their visible name and can wait for text or a window. |
| Use skills | `list_skills` finds AI skills installed on this PC. `use_skill` loads the instructions or a supporting file of one skill. |
| Run Python | `run_python` runs a script and returns its output, charts as pictures and the names of the files it wrote. It makes `.xlsx`, `.docx`, `.pptx`, `.pdf` and `.zip` files. |
| Look at media | `view_media` shows a picture, a PDF page or frames of a video. `read_image_text` reads the text in photos, scans and receipts. `annotate_image` draws boxes, arrows and labels and saves a new file. |
| Markets and news | `market_data` returns prices and price history of stocks, ETFs, indexes, currencies and crypto. `news_feed` searches the news or reads any RSS or Atom feed. |
| Remember | `memory` saves, finds and deletes notes that later chats can read. |
| Plan | `task_list` reads or replaces the session checklist. |

Example `edit_file` preview. Each edit refers to the text after the preceding edits. Repeat without `preview` to apply after review.

```json
{
  "preview": true,
  "edits": [
    { "path": "src/App.tsx", "old_text": "oldTitle", "new_text": "pageTitle", "replace_all": true },
    { "path": "src/App.tsx", "start_line": 12, "end_line": 13, "new_text": "  return <main>{pageTitle}</main>" }
  ]
}
```

Text editing supports files up to 10 MB and keeps their encoding (UTF-8, UTF-16 or windows-1252), byte order mark and line endings. Relative paths start in the selected project. For absolute Windows drive paths such as `D:\Photos\screen.png`, enable **Autonomous chats** and **Files on all drives** in the desktop window. This lets Autonomous file and media tools read, change and delete files across drives as your Windows account. Other chats keep the project scope for those tools. Turning off Autonomous chats resets this permission. Terminal and Python commands have separate access and are not confined to the selected folder. Recovery copies stay under `%LOCALAPPDATA%\BotSailer\Recovery` until you remove them. They can contain sensitive data. Type checks use the nearest tsconfig or inferred settings. Use `config` to select a leaf project in a monorepo. Install the project's dependencies for accurate results. The checker limits source projects to 3,500 files. It cannot resolve dependencies outside the chosen root.

### Screen, mouse and keyboard

The AI can look at an app with `take_screenshot` or `read_window` and act in it with `control_computer`, on a control by its visible name, on one that `read_window` listed, or at a position in the latest screenshot. Every call returns what happened, so it can check its work.

- A chat only sees pictures if its AI model and the site accept them. Otherwise the AI is told to use `read_window`, which returns text.
- Every reply holds all of it at once: the picture, the list of controls with positions, what each step led to and what changed since the last look. The AI needs no extra messages to look around.
- The chat receives everything visible in the picture, including other windows and notifications, and the titles of your open windows. Close what you do not want to share.
- Clicks and typing happen in your real apps with your account. There is no undo.
- These tools skip the BotSailer window, so the AI cannot approve its own requests with them. A terminal command you allow has no such limit. Windows also blocks it in apps that run as administrator and in permission prompts.
- One call can hold a whole sequence, such as opening a menu, waiting for a dialog and filling it in. BotSailer waits on your PC until the app is ready, so the AI does not need a message for each step.
- Move the mouse to take over. BotSailer stops at once and tells the AI to ask before it goes on. **Ctrl+Alt+Backspace** also turns the switches off. Do not type while it works.

### Python, media, markets and notes

- **Python is not a sandbox.** `run_python` uses the Python installed on your PC and runs with your Windows account permissions, like a terminal command. Without Python, the AI can offer to install it.
- Packages that a script needs are downloaded from PyPI into `%LOCALAPPDATA%\BotSailer\Python`. Your own Python stays as it is.
- Files a script writes have no recovery copy. A PDF is printed with Edge, Chrome or Brave.
- Pictures, videos, PDF pages and text recognition are handled on your PC by Windows. Text recognition covers the languages installed in Windows, and often fails on handwriting. Windows must be able to play a video, which MP4 with H.264 always allows. Its sound is not included.
- Market data comes from Yahoo Finance, which has no official public interface. It can be delayed or stop working. There are no options chains. News searches use Google News, whose feed is for personal, non-commercial use.
- Notes are saved in `%LOCALAPPDATA%\BotSailer\memory.json`. Every AI chat that uses BotSailer can read them, so keep passwords out.

### GitHub Actions

`github_actions` uses the `origin` remote on github.com. Public repositories work without signing in. GitHub shows logs and private repositories only with a token. The helper uses the environment variable `GITHUB_TOKEN` or `GH_TOKEN`, or the account of the GitHub CLI (`gh auth login`). Use a fine-grained token with read-only access to Actions, because terminal commands you approve can read environment variables too. Restart the helper after you set it.

### Installed skills

Skills you install for Claude Code, Codex, Cursor or another local agent also work in web chats. The helper looks for `SKILL.md` files in the `.<agent>/skills` folders of your user profile and the selected project, and in installed Claude and Codex plugins. New skills appear on the next call without a restart. Try this in a chat:

> List my installed skills about design, then use the best match to improve src/App.tsx.

A skill gives the AI instructions and reference files. It does not add new abilities. A skill that relies on its own scripts or on another app's tools, such as a debugger, only works as far as the BotSailer tools allow. Skill text is sent to your AI provider and can influence what the AI does, so only install skills you trust.

### HTTP requests

`http_request` works like Postman, axios or curl. The request comes from your PC, so it has no browser CORS limits and can reach local servers. Every header can be set, including `Host`, `Origin`, `Cookie` and `User-Agent`. An object `body` is sent as JSON and text is sent unchanged.

```json
{
  "url": "https://api.example.com/items/7",
  "method": "PUT",
  "headers": { "Authorization": "Bearer <token>", "X-Trace": "demo" },
  "body": { "name": "New name" }
}
```

Requests follow up to 10 redirects unless `follow_redirects` is false. `Authorization` and `Cookie` headers are dropped when a redirect leads to another site, but other custom headers are kept. `insecure` accepts self-signed certificates. A call has at most 25 seconds, less if approval takes a while. Tokens in a request appear in the chat and the BotSailer window.

### Terminal commands

`run_terminal` runs any command in PowerShell (default), CMD or Git Bash. It starts in the project folder but **is not limited to it**: a command can change or delete anything your Windows account can, with no recovery copy. It cannot answer keyboard prompts. Commands that take longer than about 10 seconds return a job ID and stop after 10 minutes unless `timeout_minutes` is higher. File edits and HTTP requests keep working while a terminal command such as a dev server runs. Only one command runs at a time.

**Read each command before allowing it.** The [switches](#run-without-asking) also cover terminal commands and HTTP requests. A web page or file the AI reads could contain hidden instructions that make it run something harmful, so leave them off while the AI works with content you do not trust. You can turn off `run_terminal` or `http_request` in the extension's tool list.

### Commands and trust

`run_command` supports `npm install`, `npm run build`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run type-check`, `bun install`, `bun test`, `bun run build`, `bun run lint` and `bun run typecheck`. The optional `path` selects a project subdirectory. One command runs at a time, with a ten-minute timeout. Slow commands return a job ID. `run_command` rejects arbitrary shell strings. Use `run_terminal` for those.

**Only approve commands in trusted projects.** Project and dependency scripts run with your Windows account permissions and can access files or networks outside the chosen folder. The project path checks apply to the file tools. The helper listens on IPv4 loopback and checks Host and extension Origin. These headers do not authenticate local programs or identify one trusted extension. Review the arguments in the window. Treat chat, webpage and command output as untrusted. Status checks and session checklists use the existing session without another prompt.

## Build from source

Use Node 26, pnpm 9.15.1, Git Bash on PATH, and Windows for the EXE. Run from the repository root.

```powershell
npm install --global pnpm@9.15.1
pnpm install --frozen-lockfile
pnpm build
pnpm type-check
pnpm build:local
```

`pnpm build:local` puts the extension from `dist` into the EXE, so run `pnpm build` first.

For scripts, `BotSailer.exe --console <project-folder>` works without a window. It prints each request and reads **Y**, **A** (all chats), **AUTO** (Autonomous chats) or **MANUAL** from standard input. `pnpm build:firefox` replaces `dist` with a Firefox build for temporary loading. Run `pnpm build` again to restore Chromium.

## Releases

The [GitHub Actions workflow](https://github.com/Botsailer/BotSailer-MCP/actions/workflows/release.yml) checks the types and builds both browser targets and the Windows harness. Pull requests do not publish anything. A successful push to `main` publishes a [release](https://github.com/Botsailer/BotSailer-MCP/releases) when the package version is new. Existing releases keep their original files.

| Download | Contents |
| --- | --- |
| `BotSailer-<version>-Windows.zip` | Chrome or Edge extension in `dist`, the EXE in `build`, README and license |
| `BotSailer.exe` | All most people need: the unsigned Windows x64 helper with the Chromium extension inside |
| `BotSailer-<version>-chrome.zip` | Unpacked Chromium extension with `manifest.json` at the root |
| `BotSailer-<version>-firefox.zip` | Firefox extension for temporary loading |
| `BotSailer-<version>-source.zip` | All tracked source files for the release commit, including the extension and harness |
| `SHA256SUMS.txt` | SHA-256 hashes for the five downloads |

For a new release, update the versions in `package.json`, `chrome-extension/package.json` and `desktop/package.json` together, then push to `main`. A matching `vX.Y.Z` tag also triggers the workflow. To retry, use **Actions → Build and release BotSailer → Run workflow** on the corresponding branch or tag.

For a local package, run `pwsh -File scripts/package-release.ps1` from a clean checkout after installing dependencies. It writes to `release/BotSailer-<version>/` and takes the source ZIP from `HEAD`.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `'pnpm' is not recognized` | Run `npm install --global pnpm@9.15.1`, then open a new terminal. Do not run `npm install` in this repository, because pnpm manages its packages. |
| The extension is turned off after a restart | Turn on **Developer mode** on the browser's extensions page. |
| Computer stays disconnected | Check that the BotSailer window is open and a project is chosen, confirm the SSE address under Settings and make sure only one helper is using port 3006. |
| `http://localhost:3006/sse` shows error 403 in a browser tab | This is expected. The helper only accepts the extension. |
| A tool is missing from a chat | Check permissions and the Computer connection, then ask for a fresh tool_lookup with query "*". |
| Web search has no results | Review the open Bing tab for a consent screen, a challenge or an empty result set. |
| The type checker cannot find a package | Select the project root, install its dependencies and choose the relevant tsconfig for the package. |
| An edit needs to be undone | Pass its recovery ID to `restore_file` with the same project folder selected. |

## Source guide

| Area | Start here |
| --- | --- |
| Chat integration | The [plugin registry](pages/content/src/plugins/plugin-registry.ts) selects an adapter such as [Venice](pages/content/src/plugins/adapters/venice-adapter.ts) or [DeepSeek](pages/content/src/plugins/adapters/deepseek-adapter.ts). |
| Browser tools | The [service worker](chrome-extension/src/background/service-worker.ts) calls `dispatchBrowserTool` in the [tool router](chrome-extension/src/background/browser-tools/tool-router.ts). [Bing search](chrome-extension/src/background/browser-tools/bing-search.ts) builds the URL and extracts results. |
| Windows startup | The [Windows launcher](desktop/windows-launcher.mjs) selects a project and calls `createLocalMcpServer` in the [local server](desktop/local-mcp-server.mjs). The [EXE builder](desktop/build-windows-exe.mjs) bundles the helper with the [extension](desktop/bundled-extension.mjs). |
| Window and approvals | [Approvals](desktop/approvals.mjs) decides what runs without asking. The [window](desktop/window/App.cs) only shows it. [Updates](desktop/updates.mjs) checks GitHub and replaces the EXE. |
| Screen control | [Screen tools](desktop/tools/screen.mjs) defines the tools and [ScreenTools.cs](desktop/window/ScreenTools.cs) carries them out. |
| Autonomous | [Autonomous](pages/content/src/core/autonomous.ts) covers one chat, and the [automation service](pages/content/src/services/automation.service.ts) delivers results. |
| Files and editing | [Workspace files](desktop/tools/workspace-files.mjs) handles path checks and recovery. [Text edits](desktop/tools/text-edits.mjs) validates, previews and applies changes. |
| Code intelligence | [TypeScript analysis](desktop/tools/typescript-analysis.mjs) provides diagnostics and symbol lookup. [Project inspection](desktop/tools/project-inspection.mjs) handles file search, Git and notebooks. |
| Skills | [Skills](desktop/tools/skills.mjs) finds installed skills and loads their instructions. |
| Commands | The [command runner](desktop/tools/command-runner.mjs) launches, monitors and stops project tasks and terminal commands. |
| HTTP requests | [HTTP requests](desktop/tools/http-request.mjs) sends requests, follows redirects and decodes responses. |

Keep public tool names and argument schemas stable when renaming internal modules. The [Windows workflow](.github/workflows/release.yml) runs the builds and integration tests. Git ignores local `.env` settings, installed dependencies and generated release folders.

## Credits

BotSailer builds on [MCP SuperAssistant by Saurabh Patel](https://github.com/srbhptl39/MCP-SuperAssistant). The [MIT license](LICENSE) retains the original attribution and covers the BotSailer modifications by botsailer. The desktop tool set combines common coding workflows from the [VS Code tool reference](https://code.visualstudio.com/docs/agents/reference/tools-reference) and [DeepSeek Harness catalog](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-catalog.md). It operates independently of both products. It does not include the full IDE, debugger or autonomous subagents.
