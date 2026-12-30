<!--
     __                      __  ___
    / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
   / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
  / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
 /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/

 cavira oss (c) 2026  -  nullure (c) 2026
 ==========================================================
 file  : integrations/mcp-configs/README.md
 usage : configures the LongMemory mcp-configs integration
-->

# LongMemory MCP configuration packs

These ready-to-merge templates connect hosts that support MCP without requiring a dedicated plugin runtime.

Every template starts the server through `npx -y longmemory@latest mcp --project current`, so no host needs LongMemory installed globally; `npx` fetches the published package on first use. For the file-based hosts below, `npx -y longmemory@latest connect <host>` writes the config for you — no copying needed. For faster startup, install the CLI with `npm install --global longmemory` and change the entry to `command: "longmemory"` with `args: ["mcp", "--project", "current"]`.

| Template | Host |
|---|---|
| `cline.json` | Cline |
| `cursor.json` | Cursor |
| `continue.yaml` | Continue |
| `librechat.yaml` | LibreChat (Streamable HTTP) |
| `windsurf.json` | Windsurf user-level config |
| `vscode.json` | VS Code workspace |
| `qoder.json` | Qoder |
| `hermes.yaml` | Hermes Agent |
| `zed.json` | Zed |
| `goose.yaml` | Goose |
| `kiro.json` | Kiro |
| `trae.json` | Trae |
| `roo.json` | Roo Code |
| `amazon-q.json` | Amazon Q Developer CLI |
| `claude-desktop.json` | Claude Desktop |
| `warp.json` | Warp |
| `junie.json` | JetBrains Junie |
| `openhands.toml` | OpenHands |
| `droid.json` | Droid (Factory) |
| `amp.json` | Amp (Sourcegraph) |
| `crush.json` | Crush (Charm) |
| `copilot-cli.json` | GitHub Copilot CLI |
| `anythingllm.json` | AnythingLLM |
| `visual-studio.json` | Visual Studio 2026 |
| `firebase-studio.json` | Firebase Studio |

Replit, Google Jules, Open WebUI, Raycast, Bolt.new, Lovable, and Augment Code configure MCP through their own UIs or remote URLs; see their sections below.

## Cline

Merge `cline.json` into the MCP settings opened from Cline's **MCP Servers > Configure** panel, or use it as `~/.cline/mcp.json` with Cline CLI. The server starts through local stdio and leaves all tools approval-gated.

## Cursor

Merge `cursor.json` into `~/.cursor/mcp.json`, or into the project's `.cursor/mcp.json`. Cursor starts the server over local stdio; the template stores no credentials.

## Continue

Copy `continue.yaml` into the workspace's `.continue/mcpServers/` directory. LongMemory tools are available in Continue agent mode.

## LibreChat

Merge `librechat.yaml` into `librechat.yaml`, set `LONGMEMORY_API_KEY` in the LibreChat server environment, and start LongMemory with:

```bash
longmemory serve --mcp-http
```

The sample assumes LibreChat runs in Docker and LongMemory runs on the host. Change both `url` and `mcpSettings.allowedAddresses` together for another deployment topology.

## Windsurf and Devin

Merge `windsurf.json` into `~/.config/devin/mcp_config.json`. The template uses the `mcpServers` container and local stdio; keep workspace-specific instructions in `.windsurf/rules/`.

## VS Code

Merge `vscode.json` into the workspace's `.vscode/mcp.json`, or add it to a user-level `mcp.json`. VS Code uses the `servers` container and requires `type: "stdio"`; `code --add-mcp` is the CLI path for user-level servers.

## Qoder

Merge `qoder.json` into `mcpServers` in `~/.qoder/settings.json` for every project, or into `<project>/.qoder/settings.json`, `<project>/.qoder/settings.local.json`, or `<project>/.mcp.json` for one project. Project-level servers require approval in Qoder unless `mcp.enableAllProjectMcpServers` is set. The CLI equivalent is `qoder mcp add longmemory -- npx -y longmemory@latest mcp --project current`.

## Hermes Agent

Merge `hermes.yaml` into the top-level `mcp_servers:` key of the active Hermes configuration — the nested `mcp: servers:` shape is not read. The CLI equivalent is `hermes mcp add longmemory --command npx --args -y longmemory@latest mcp --project current` (put `--args` last; it consumes the remaining arguments). In Docker, the `longmemory` binary must resolve inside the Hermes container. After a change, run `/reload-mcp` or restart the gateway.

## Zed

Merge `zed.json` into `context_servers` in `~/.config/zed/settings.json`, or into the project's `.zed/settings.json`. Zed launches the server over local stdio; the Settings → AI → MCP Servers panel shows the connection status.

## Goose

Merge `goose.yaml` into the `extensions:` map in `~/.config/goose/config.yaml`. Goose uses its own field names: the executable is `cmd`, not `command`, and stdio servers declare `type: stdio`.

## Kiro

Merge `kiro.json` into `~/.kiro/settings/mcp.json` for all workspaces, or `.kiro/settings/mcp.json` in the workspace. Workspace settings win on conflicts. If Kiro cannot find the binary, use the absolute path from `which npx` in `command`; Kiro does not inherit your shell's `PATH`.

## Trae

Create `mcp.json` in the project's `.trae/` directory with the contents of `trae.json`, after enabling **Project MCP** in Settings → MCP. Project servers load automatically when their capabilities are needed; the template uses the `mcpServers` container and local stdio.

## Roo Code

Merge `roo.json` into `~/.roo/mcp.json`, or paste it into the MCP Servers configuration panel. Roo Code reads the Cline-style `mcpServers` container; the template keeps tools approval-gated with an empty `autoApprove` list.

## Amazon Q Developer CLI

Merge `amazon-q.json` into `~/.aws/amazonq/mcp.json` for all projects, or `.amazonq/mcp.json` in the workspace. Both files are combined when both exist. The CLI equivalent is `qchat mcp add --name longmemory --command "npx -y longmemory@latest mcp --project current" --scope global`.

## Claude Desktop

Merge `claude-desktop.json` into `claude_desktop_config.json` (`~/Library/Application Support/Claude/` on macOS, `%APPDATA%\Claude\` on Windows). Restart Claude Desktop after saving; the server appears under the tools plug icon.

## Augment Code

Augment manages MCP through its own settings; no template file is needed. Add LongMemory with the Auggie CLI, which writes the stdio server entry to `~/.augment/settings.json`:

```bash
auggie mcp add longmemory --command npx --args "-y longmemory@latest mcp --project current"
```

Pass `--project` or `--local` to write `.augment/settings.json` in the current project instead.

## Warp

Merge `warp.json` into `~/.warp/.mcp.json` for every project, or into `{repo_root}/.warp/.mcp.json` for one project (project files require approval and never auto-spawn). The Warp Agent CLI reads the same `mcpServers` shape from `~/.warp_cli/.mcp.json`. Warp also inherits configs from third-party agent providers such as Claude Code and Codex.

## JetBrains Junie

Merge `junie.json` into `~/.junie/mcp/mcp.json` for all projects, or `.junie/mcp/mcp.json` in the project root to share it with the team. The Junie MCP Settings page in a JetBrains IDE edits the same files; `/mcp` in the Junie CLI lists and activates the servers.

## OpenHands

Merge `openhands.toml` into the `[mcp]` section of `~/.openhands/config.toml` (or a project `config.toml`). The `stdio_servers` entry must be an inline table. OpenHands recommends MCP proxies for production, but direct stdio works for local development; the Agent Canvas UI stores its servers in `~/.openhands/settings.json` instead.

## Droid (Factory)

Merge `droid.json` into `~/.factory/mcp.json` for your user, or `.factory/mcp.json` in the project root for the team (committed to the repo; keep secrets out of it). `droid mcp add` writes to the user config, and Droid reloads automatically when the file changes.

## Amp (Sourcegraph)

Merge `amp.json` into `~/.config/amp/settings.json` under the `amp.mcpServers` key (`.amp/settings.json` for workspace scope; workspace servers need `amp mcp approve`). The CLI equivalent is `amp mcp add longmemory -- npx -y longmemory@latest mcp --project current`.

## Crush (Charm)

Merge `crush.json` into `crush.json` in the project root, or `~/.config/crush/crush.json` globally. Crush keeps servers under its own `mcp` key, and `.crush.json` takes precedence over `crush.json`. The `mcp add` command in the `crushrc` writes the same entry.

## GitHub Copilot CLI

Merge `copilot-cli.json` into `~/.copilot/mcp-config.json`, or add the server from a session with `/mcp add`. This is the Copilot CLI's own user-level config, separate from the VS Code Copilot workspace pack in `copilot-longmemory`.

## Firebase Studio

Merge `firebase-studio.json` into `.idx/mcp.json` in the workspace (create the file with the Firebase Studio: Add MCP Server command if it does not exist). Firebase Studio supports stdio servers; set any needed environment variables through the workspace `.env` file.

## Replit and Google Jules

Replit and Jules connect to remote MCP servers through their settings UIs, so no template file applies. Run LongMemory as a reachable HTTP endpoint:

```bash
longmemory serve --mcp-http --host 0.0.0.0
```

In Replit, open **Settings → Integrations → Your integrations → Add custom → Add personal MCP server** and point it at the URL (set `LONGMEMORY_API_KEY` and add the bearer header under Advanced settings). In Jules, add a service connection on the Settings page with the same URL.

## AnythingLLM

Merge `anythingllm.json` into `anythingllm_mcp_servers.json` in the AnythingLLM storage `plugins` directory (created automatically the first time you open the Agent Skills page, on desktop and Docker alike). The `mcpServers` container also accepts `"type": "streamable"` entries with a URL when LongMemory runs as a shared HTTP service.

## Visual Studio 2026

Merge `visual-studio.json` into the workspace `.mcp.json`, or into `%USERPROFILE%\.mcp.json` for all solutions. Visual Studio 2026 reads the standard `mcpServers` container over local stdio.

## Open WebUI

Open WebUI connects to Streamable HTTP servers from the admin panel: **Settings > Integrations > Tools > + > MCP**. Run `longmemory serve --mcp-http --host 0.0.0.0`, enter the reachable URL (for Open WebUI in Docker, `http://host.docker.internal:7331/mcp`), verify the connection, and switch the server on per chat. For a stdio server, front it with Open WebUI's `mcpo` proxy instead.

## Raycast

Use Raycast's **Install MCP Server** command: name it `LongMemory`, choose Standard Input/Output, set Command to `npx` and Arguments to `-y longmemory@latest mcp --project current`. Raycast starts the stdio process and pulls in the tool list automatically.

## Bolt.new and Lovable

Bolt.new and Lovable reach only remote HTTP servers, so give them a deployed endpoint instead of a local file:

```bash
longmemory serve --mcp-http --host 0.0.0.0
```

In Bolt.new, open the chatbox **+ > Connectors > Manage connectors > Custom MCP server** and enter the URL with transport HTTP (API-key auth when `LONGMEMORY_API_KEY` is set). In Lovable, open the connector catalog, choose **Add custom > MCP server**, and enter the same URL.
