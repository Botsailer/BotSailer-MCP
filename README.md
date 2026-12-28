# BotSailer

**1.0.0** · **botsailer** · 27 December 2026 · [MIT](LICENSE)

BotSailer lets you search the web, inspect a project, preview a change and run a build from an AI chat. It works with [Venice Agent](https://venice.ai/chat/agent), [Venice Classic](https://venice.ai/chat/classic), [DeepSeek](https://chat.deepseek.com/) and [other supported chats](chrome-extension/manifest.ts).

| What you want to do | What you need |
| --- | --- |
| Search Bing or read a tab | The browser extension and permission for the site |
| Read files, edit code or check TSX | The extension and the Windows helper |
| Build, install packages or run tests | The helper and the corresponding npm or Bun installation |
| Use the AI skills installed on your PC | The extension and the Windows helper |
| Send HTTP requests or run terminal commands | The extension and the Windows helper |
| Review local Git changes | The helper, Git on PATH and a repository selected as the project |

## Quick start

Download and extract the [latest Windows ZIP](https://github.com/Botsailer/BotSailer-MCP/releases/latest) or [build from source](#build-from-source). The source archive excludes generated files, including the EXE and the extension bundle.

1. In Chrome or Edge, open **Extensions**, enable **Developer mode**, choose **Load unpacked** and select the `dist` folder that contains `manifest.json`. Keep the folder in place and reload any open chat tabs.
2. For search, open **Settings → Allow Bing for web search** and approve access to `www.bing.com`. Leave **Your AI can read tabs** enabled. General tab control is optional.
3. For local tools, open `build\BotSailer.exe` and choose a trusted project folder. You can also drag a folder onto the EXE. Keep the console open. **Computer** in the chat sidebar should show 24 tools.
4. Start a new chat with BotSailer instructions enabled. Review the tool card in the chat. For a local operation, check the arguments in the console and type **Y** followed by **Enter** within 22 seconds to approve. **Enter** alone declines. To stop being asked, see [Allow all](#allow-all-desktop-requests).

To select the project directly in PowerShell or CMD, run the following from the extracted folder.

```powershell
.\build\BotSailer.exe "C:\Projects\My App"
```

The unsigned Windows helper includes Node and TypeScript 5.9.3. It starts a local MCP server at `http://localhost:3006/sse`. Press **Ctrl+C** to stop it.

## Automatic conversations in Venice

Open **Tools → Auto mode** beside the Venice message field. This one switch enables running eligible tools, adding results and sending them back to the model. Turn it off to run, insert and send manually. Your selection persists for the site. Enable it only in chats and with MCP servers you trust. Tool output can contain private data.

Regular Auto mode asks for each Bing search and follows your browser action preferences. The Windows helper asks before file and command operations. **Done** means the tool finished. **Run again** repeats it.

### Allow all desktop requests

Type **A** and press **Enter** at any request in the helper to allow it and all later ones. This works on every supported chat site and does not need Autonomous. It covers every chat in that browser extension, including edits, deletion, HTTP requests and any terminal command, until you type **MANUAL** or close the helper. The helper still prints each request. Use it only while you trust the content of all your open chats.

### Hands-free mode

1. Update both the extension and the EXE. Reload the extension, refresh Venice and open a trusted chat.
2. In **Tools**, enable **Autonomous** and confirm. This temporarily enables automatic execution and delivery for new calls in this chat, including Bing searches and permitted browser actions. Browser permissions, disabled tools, blocked sites and desktop command limits still apply.
3. On the first local operation, check the project, extension ID and request in the EXE. Within 22 seconds type **AUTO** and press **Enter** to allow subsequent local operations for this chat on this connection. **Y** approves only the current request. The old EXE only accepts **Y**.
4. BotSailer waits for every call in a reply, then sends all the results together in one message. Enable **Send as file** to use a single text attachment where the Venice upload field is available. It waits for Send to appear even if the empty prompt shows Voice. A draft or an unsent upload holds delivery until you clear or send it. An unfinished call or missing Send button can also pause it. A call to a disabled or unknown tool returns an error to the AI, so the work continues.
5. Autonomous opens tabs behind the chat. A tab it opened closes once the AI has read it, and the cursor returns to the message box. Tabs stay open if you opened them, switched to them yourself, or the AI clicked or typed in them.
6. If a result cannot be sent yet, the bar above the message box says why, for example an unsent file or draft. BotSailer keeps trying. **Send now** sends the result together with whatever is in the box.
7. You can switch to another tab or window while it works. Keep the chat tab open. BotSailer keeps its own timing there, but Venice controls how it streams a reply in a background tab.

**Only use Autonomous with trusted content.** Instructions embedded in a page or tool output could cause unwanted actions. The model can see results and act on permitted tabs. Desktop approval covers reads, edits, deletion and allowed commands, including scripts that run with your Windows account permissions.

Type **MANUAL** in the helper to restore desktop prompts for future calls. It also ends **A** (allow all). Press **Ctrl+C** to stop the helper. A new connection needs fresh approval. Turn off **Autonomous**, switch chats or reload Venice to return to your previous browser settings. If regular Auto mode was on before, turn that off too for manual control.

If you started the EXE after opening the chat, ask “Use tool_lookup with query * to refresh the list of connected tools.” This checks the current connection and lists enabled tools without starting a new chat.

## Try it in chat

> Use web_search to find the official TypeScript JSX handbook. Give me the source links.

> Check src/App.tsx for type errors. Show me the offending lines and preview the smallest fix. Wait for me to review it.

> Run npm run build and report the exit code. If the job is still running, use command_status to check it.

## How it works

The chat adapter adds tool instructions to the conversation and detects structured calls in the assistant's replies. The extension displays each call as a card and routes it to the browser or to the selected MCP server.

- **Browser** operations run in the extension. The extension checks site permissions and the blocked-site list before reading a page.
- **Desktop** operations go through the Windows helper. It checks project paths and handles local approvals. A remote or third-party MCP server may use different rules.
- **Results** return to the card. Review the content before submitting it to your AI provider, especially if you enable automatic insertion or submission. Files, command output and search snippets can contain sensitive or misleading information.

## Web search

`web_search` accepts `query` and an optional `limit` from 1 to 10 (default 5). Each search requires a click on the card unless you enabled Autonomous in this Venice chat. The extension sends the query to Bing in a new background tab using the browser language and region when available. It extracts ranked titles, URLs and snippets and leaves the results open. In Autonomous the tab closes after a successful search and stays open if Bing needs your attention. No API key is required. Search quality varies. Consent screens, challenges, redirects or changes in page layout can prevent extraction. Never include secrets in a search query. Verify sources before acting on them.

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
| Use skills | `list_skills` finds AI skills installed on this PC. `use_skill` loads the instructions or a supporting file of one skill. |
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

Text editing supports files up to 10 MB and keeps their encoding (UTF-8, UTF-16 or windows-1252), byte order mark and line endings. Use project-relative paths. Recovery copies stay under `%LOCALAPPDATA%\BotSailer\Recovery` until you remove them. They can contain sensitive data. Type checks use the nearest tsconfig or inferred settings. Use `config` to select a leaf project in a monorepo. Install the project's dependencies for accurate results. The checker limits source projects to 3,500 files. It cannot resolve dependencies outside the chosen root.

### GitHub Actions

`github_actions` uses the `origin` remote on github.com. Public repositories work without signing in. GitHub shows logs and private repositories only with a token. The helper uses the environment variable `GITHUB_TOKEN` or `GH_TOKEN`, or the account of the GitHub CLI (`gh auth login`). Use a fine-grained token with read-only access to Actions, because terminal commands you approve can read environment variables too. Restart the helper after you set it.

### Installed skills

Skills you install for Claude Code, Codex, Cursor or another local agent also work in web chats. The helper looks for `SKILL.md` files in the `.<agent>/skills` folders of your user profile and the selected project, and in installed Claude and Codex plugins. New skills appear on the next call without a restart. Try this in a chat:

> List my installed skills about design, then use the best match to improve src/App.tsx.

A skill gives the AI instructions and reference files. It does not add new abilities. A skill that relies on its own scripts or on another app's tools, such as desktop control, only works as far as the BotSailer tools allow. Skill text is sent to your AI provider and can influence what the AI does, so only install skills you trust.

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

Requests follow up to 10 redirects unless `follow_redirects` is false. `Authorization` and `Cookie` headers are dropped when a redirect leads to another site, but other custom headers are kept. `insecure` accepts self-signed certificates. A call has at most 25 seconds, less if approval takes a while. Tokens in a request appear in the chat and the helper console.

### Terminal commands

`run_terminal` runs any command in PowerShell (default), CMD or Git Bash. It starts in the project folder but **is not limited to it**: a command can change or delete anything your Windows account can, with no recovery copy. It cannot answer keyboard prompts. Commands that take longer than about 10 seconds return a job ID and stop after 10 minutes unless `timeout_minutes` is higher. File edits and HTTP requests keep working while a terminal command such as a dev server runs. Only one command runs at a time.

**Read each command before allowing it.** **A** (allow all) and **AUTO** also cover terminal commands and HTTP requests. A web page or file the AI reads could contain hidden instructions that make it run something harmful, so avoid them while the AI works with content you do not trust. You can turn off `run_terminal` or `http_request` in the extension's tool list.

### Commands and trust

`run_command` supports `npm install`, `npm run build`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run type-check`, `bun install`, `bun test`, `bun run build`, `bun run lint` and `bun run typecheck`. The optional `path` selects a project subdirectory. One command runs at a time, with a ten-minute timeout. Slow commands return a job ID. `run_command` rejects arbitrary shell strings. Use `run_terminal` for those.

**Only approve commands in trusted projects.** Project and dependency scripts run with your Windows account permissions and can access files or networks outside the chosen folder. The project path checks apply to the file tools. The helper listens on IPv4 loopback and checks Host and extension Origin. These headers do not authenticate local programs or identify one trusted extension. Review the requesting extension and arguments in the console. Treat chat, webpage and command output as untrusted. Status checks and session checklists use the existing session without another prompt.

## Build from source

Use Node 26, pnpm 9.15.1, Git Bash on PATH, and Windows for the EXE. The desktop tests also use npm, Git and Bun. Run from the repository root.

```powershell
npm install --global pnpm@9.15.1
pnpm install --frozen-lockfile
pnpm build
pnpm type-check
pnpm build:local
pnpm test:local
pnpm exec playwright install chromium
pnpm test:search
pnpm test:venice
pnpm test:desktop
```

`pnpm test:desktop` uses a disposable project, Chromium and the built EXE on port 3006. Close any running helper first. Venice tests use simulated conversations and do not send messages to real accounts. `pnpm build:firefox` replaces `dist` with a Firefox build for temporary loading. Run `pnpm build` again to restore Chromium.

## Releases

The [GitHub Actions workflow](https://github.com/Botsailer/BotSailer-MCP/actions/workflows/release.yml) builds both browser targets and the Windows harness and runs integration tests. Pull requests only run checks. A successful push to `main` publishes a [release](https://github.com/Botsailer/BotSailer-MCP/releases) when the package version is new. Existing releases keep their original files.

| Download | Contents |
| --- | --- |
| `BotSailer-<version>-Windows.zip` | Chrome or Edge extension in `dist`, the EXE in `build`, README and license |
| `BotSailer.exe` | Standalone unsigned Windows x64 harness |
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
| Computer stays disconnected | Check the console, confirm the SSE address under Settings and make sure only one helper is using port 3006. |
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
| Windows startup | The [Windows launcher](desktop/windows-launcher.mjs) selects a project and calls `createLocalMcpServer` in the [local server](desktop/local-mcp-server.mjs). The [EXE builder](desktop/build-windows-exe.mjs) bundles the helper. |
| Files and editing | [Workspace files](desktop/tools/workspace-files.mjs) handles path checks and recovery. [Text edits](desktop/tools/text-edits.mjs) validates, previews and applies changes. |
| Code intelligence | [TypeScript analysis](desktop/tools/typescript-analysis.mjs) provides diagnostics and symbol lookup. [Project inspection](desktop/tools/project-inspection.mjs) handles file search, Git and notebooks. |
| Skills | [Skills](desktop/tools/skills.mjs) finds installed skills and loads their instructions. |
| Commands | The [command runner](desktop/tools/command-runner.mjs) launches, monitors and stops project tasks and terminal commands. |
| HTTP requests | [HTTP requests](desktop/tools/http-request.mjs) sends requests, follows redirects and decodes responses. |
| Verification | [Desktop tests](desktop/tests/local-mcp-server.test.mjs), [Windows integration](scripts/windows-integration.test.cjs), [Venice chat](scripts/venice-chat.test.cjs) and [web search](scripts/web-search.test.cjs) cover the main workflows. |

Keep public tool names and argument schemas stable when renaming internal modules. The [Windows workflow](.github/workflows/release.yml) runs the builds and integration tests. Git ignores local `.env` settings, installed dependencies and generated release folders.

## Credits

BotSailer builds on [MCP SuperAssistant by Saurabh Patel](https://github.com/srbhptl39/MCP-SuperAssistant). The [MIT license](LICENSE) retains the original attribution and covers the BotSailer modifications by botsailer. The desktop tool set combines common coding workflows from the [VS Code tool reference](https://code.visualstudio.com/docs/agents/reference/tools-reference) and [DeepSeek Harness catalog](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-catalog.md). It operates independently of both products. It does not include the full IDE, debugger or autonomous subagents.
