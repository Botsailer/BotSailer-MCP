# BotSailer

**1.0.2** · **botsailer** · 27 December 2026 · [MIT](LICENSE)

BotSailer lets you search the web, inspect a project, preview a change and run a build from an AI chat. It works with [Venice Agent](https://venice.ai/chat/agent), [Venice Classic](https://venice.ai/chat/text), [DeepSeek](https://chat.deepseek.com/) and [other supported chats](chrome-extension/manifest.ts).

| What you want to do | What you need |
| --- | --- |
| Search Bing or read a tab | The browser extension and permission for the site |
| Read files, edit code or check TSX | The extension and the Windows helper |
| Build, install packages or run tests | The helper and the corresponding npm or Bun installation |
| Review local Git changes | The helper, Git on PATH and a repository selected as the project |

## Quick start

Download and extract the [latest Windows ZIP](https://github.com/Botsailer/BotSailer-MCP/releases/latest) or [build from source](#build-from-source). The source archive excludes generated files, including the EXE and the extension bundle.

1. In Chrome or Edge, open **Extensions**, enable **Developer mode**, choose **Load unpacked** and select the `dist` folder that contains `manifest.json`. Keep the folder in place and reload any open chat tabs.
2. For search, open **Settings → Allow Bing for web search** and approve access to `www.bing.com`. Leave **Your AI can read tabs** enabled. General tab control is optional.
3. For local tools, open `build\BotSailer.exe` and choose a trusted project folder. You can also drag a folder onto the EXE. Keep the console open. **Computer** in the chat sidebar should show 18 tools.
4. Start a new chat with BotSailer instructions enabled. Review the tool card in the chat. For a local operation, check the arguments in the console and type **Y** followed by **Enter** within 22 seconds to approve. **Enter** alone declines.

To select the project directly in PowerShell or CMD, run the following from the extracted folder.

```powershell
.\build\BotSailer.exe "C:\Projects\My App"
```

The unsigned Windows helper includes Node and TypeScript 5.9.3. It starts a local MCP server at `http://localhost:3006/sse`. Press **Ctrl+C** to stop it.

## Automatic conversations in Venice

Open **Tools → Auto mode** beside the Venice message field. This one switch enables running eligible tools, adding results and sending them back to the model. Turn it off to run, insert and send manually. Your selection persists for the site. Enable it only in chats and with MCP servers you trust. Tool output can contain private data.

Regular Auto mode asks for each Bing search and follows your browser action preferences. The Windows helper asks before file and command operations. **Done** means the tool finished. **Run again** repeats it.

### Hands-free mode

1. Update both the extension and the EXE. Reload the extension, refresh Venice and open a trusted chat.
2. In **Tools**, enable **Autonomous** and confirm. This temporarily enables automatic execution and delivery for new calls in this chat, including Bing searches and permitted browser actions. Browser permissions, disabled tools, blocked sites and desktop command limits still apply.
3. On the first local operation, check the project, extension ID and request in the EXE. Within 22 seconds type **AUTO** and press **Enter** to allow subsequent local operations for this chat on this connection. **Y** approves only the current request. The old EXE only accepts **Y**.
4. BotSailer attaches all results for the turn as text and sends them together. Enable **Send as file** to use a single text attachment where the Venice upload field is available. It waits for Send to appear even if the empty prompt shows Voice. A draft, other file, unfinished call or missing Send button can pause delivery.

**Only use Autonomous with trusted content.** Instructions embedded in a page or tool output could cause unwanted actions. The model can see results and act on permitted tabs. Desktop approval covers reads, edits, deletion and allowed commands, including scripts that run with your Windows account permissions.

Type **MANUAL** in the helper to restore desktop prompts for future calls. Press **Ctrl+C** to stop the helper. A new connection needs fresh approval. Turn off **Autonomous**, switch chats or reload Venice to return to your previous browser settings. If regular Auto mode was on before, turn that off too for manual control.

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

`web_search` accepts `query` and an optional `limit` from 1 to 10 (default 5). Each search requires a click on the card unless you enabled Autonomous in this Venice chat. The extension sends the query to Bing in a new background tab using the browser language and region when available. It extracts ranked titles, URLs and snippets and leaves the results open. No API key is required. Search quality varies. Consent screens, challenges, redirects or changes in page layout can prevent extraction. Never include secrets in a search query. Verify sources before acting on them.

Browser tools can also list permitted tabs, read text or a selection, inspect controls and wait for page changes. Optional tab control adds open, navigate, focus, close and interact actions. Additional sites require permission.

## Desktop tools

| Task | Tool and behavior |
| --- | --- |
| Explore | `project_info` lists package scripts and dependencies. `list_files` lists a folder. `search_files` combines glob, text and regular expression search. |
| Read | `read_file` accepts one-based inclusive line ranges, numbered output or a character offset. |
| Create and organize | `create_directory` creates nested folders. `create_file` and `move_file` refuse overwrites. |
| Edit | `edit_file` supports exact replacement, replace all, line replacement, insertion, deletion, multi-file batches and preview. |
| Recover | `delete_file` removes one regular file. `restore_file` accepts a recovery ID from a previous edit or deletion. |
| Check code | `check_types` reports file, line, column and TypeScript diagnostic code for TS, TSX, JS and JSX. `inspect_symbol` provides outline, search, hover, definitions, references and implementations. |
| Review | `git_changes` returns status, diff, staged changes or recent history at a Git root. `notebook` lists Jupyter cells, reads text output or replaces a cell source and clears its outputs. |
| Run tasks | `run_command` starts a supported task. `command_status` and `cancel_command` take the returned `job_id` for the same connection. |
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

Text editing supports UTF-8 files up to 1 MiB. Use project-relative paths. Recovery copies stay under `%LOCALAPPDATA%\BotSailer\Recovery` until you remove them. They can contain sensitive data. Type checks use the nearest tsconfig or inferred settings. Use `config` to select a leaf project in a monorepo. Install the project's dependencies for accurate results. The checker limits source projects to 3,500 files. It cannot resolve dependencies outside the chosen root.

### Commands and trust

Supported commands are `npm install`, `npm run build`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run type-check`, `bun install`, `bun test`, `bun run build`, `bun run lint` and `bun run typecheck`. The optional `path` selects a project subdirectory. One command runs at a time, with a ten-minute timeout. Slow commands return a job ID. The helper rejects arbitrary shell strings.

**Only approve commands in trusted projects.** Project and dependency scripts run with your Windows account permissions and can access files or networks outside the chosen folder. The project path checks apply to the file tools. The helper listens on IPv4 loopback and checks Host and extension Origin. These headers do not authenticate local programs or identify one trusted extension. Review the requesting extension and arguments in the console. Treat chat, webpage and command output as untrusted. Status checks and session checklists use the existing session without another prompt.

## Build from source

Use Node 26, pnpm 9.15.1, Git Bash on PATH, and Windows for the EXE. The desktop tests also use npm, Git and Bun. Run from the repository root.

```powershell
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
| Computer stays disconnected | Check the console, confirm the SSE address under Settings and make sure only one helper is using port 3006. |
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
| Commands | The [command runner](desktop/tools/command-runner.mjs) launches, monitors and stops project tasks. |
| Verification | [Desktop tests](desktop/tests/local-mcp-server.test.mjs), [Windows integration](scripts/windows-integration.test.cjs), [Venice chat](scripts/venice-chat.test.cjs) and [web search](scripts/web-search.test.cjs) cover the main workflows. |

Keep public tool names and argument schemas stable when renaming internal modules. The [Windows workflow](.github/workflows/release.yml) runs the builds and integration tests. Git ignores local `.env` settings, installed dependencies and generated release folders.

## Credits

BotSailer builds on [MCP SuperAssistant by Saurabh Patel](https://github.com/srbhptl39/MCP-SuperAssistant). The [MIT license](LICENSE) retains the original attribution and covers the BotSailer modifications by botsailer. The desktop tool set combines common coding workflows from the [VS Code tool reference](https://code.visualstudio.com/docs/agents/reference/tools-reference) and [DeepSeek Harness catalog](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-catalog.md). It operates independently of both products. It does not include the full IDE, general-purpose shell, debugger or autonomous subagents.
