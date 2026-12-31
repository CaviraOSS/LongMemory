<!--
     __                      __  ___
    / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
   / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
  / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
 /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/

 cavira oss (c) 2026  -  nullure (c) 2026
 ==========================================================
 file  : README.md
 usage : introduces LongMemory, its architecture, integrations, and deployment options
-->

# LongMemory

> **Durable, temporal, governed memory for AI agents. Not just RAG. Not just a vector database. Local-first and self-hosted.**

[![npm](https://img.shields.io/npm/v/longmemory.svg)](https://www.npmjs.com/package/longmemory)
[![PyPI](https://img.shields.io/pypi/v/longmemory-sdk.svg)](https://pypi.org/project/longmemory-sdk/)
[![VS Code](https://img.shields.io/badge/VS%20Code-LongMemory-007ACC?logo=visualstudiocode)](https://marketplace.visualstudio.com/items?itemName=CaviraOSS.longmemory-vscode)
[![Container](https://img.shields.io/badge/GHCR-longmemory-2496ED?logo=docker)](https://github.com/CaviraOSS/LongMemory/pkgs/container/longmemory)
[![License](https://img.shields.io/github/license/CaviraOSS/LongMemory)](LICENSE)

[![Watch Video](https://img.youtube.com/vi/tREFsh3J0b0/maxresdefault.jpg)](https://www.youtube.com/watch?v=tREFsh3J0b0)

<a href="https://trendshift.io/repositories/15645?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-15645" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/15645/daily?language=TypeScript" alt="CaviraOSS%2FLongMemory | Trendshift" width="250" height="55"/></a>

LongMemory is made possible by the support of our sponsors and partners.

<table>
  <tr>
    <td align="center" width="280">
      <a href="https://leaflow.net" target="_blank" rel="noopener">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://leaflow.net/badges/sponsored-en-dark.svg" />
          <source media="(prefers-color-scheme: light)" srcset="https://leaflow.net/badges/sponsored-en-light.svg" />
          <img alt="Sponsored by Leaflow" src="https://leaflow.net/badges/sponsored-en-light.svg" height="40" />
        </picture>
      </a>
      <br /><sub>Infrastructure sponsorship</sub>
    </td>
    <td align="center" width="280">
      <a href="https://bf16.ai" target="_blank" rel="noopener">
        <img alt="Inference partner — bf16.ai" src="https://img.shields.io/badge/Inference%20partner-bf16.ai-8B5CF6?style=for-the-badge" height="40" />
      </a>
      <br /><sub>1M-context uncensored LLM API · zero data retention</sub>
    </td>
  </tr>
</table>

<p>
  <sub>For sponsorship opportunities, contact <a href="mailto:nullure@cavira.app">nullure@cavira.app</a>.</sub>
</p>

LongMemory is a cognitive memory engine for LLM applications and autonomous agents.

- Durable local-first storage with SQLite
- Immutable content, provenance, and temporal truth
- Strict, historical, associative, grounded, and multilingual recall
- Explainable evidence selection and token-bounded context
- Governed project memory, Skills, Chat Memory, LLM-Wiki, and CodeGraph
- One TypeScript engine across npm, CLI, HTTP, MCP, dashboard, and VS Code
- Native integrations for agent hosts, automation tools, and Python frameworks

Your model stays stateless. **Your application stops being amnesiac.**

---

## 1. Use It in 10 Seconds

### Install as a library

```bash
npm install longmemory
```

```ts
import { createMemory } from 'longmemory';

const memory = await createMemory();
await memory.ingest({
    user_id: 'alice',
    text: 'I prefer TypeScript for backend services',
});

const result = await memory.recall({
    text: 'What language does Alice prefer?',
    mode: 'strict',
});

console.log(result);
await memory.close();
```

No service or external database is required for in-memory use.

For optional evidence-grounded answers with your own model, use the exported
`answer_from_evidence` adapter. It accepts authorized evidence, validates cited
excerpts, and makes at most one model call; ordinary recall is unchanged.
See [docs/answering.md](docs/answering.md) for policies, limits, and integration.

### Persist with SQLite

```ts
const memory = await createMemory({
    store: 'sqlite',
    db_path: './longmemory.db',
    tenant_id: 'acme',
    user_id: 'alice',
});
```

Reopening the same database restores nodes, worlds, entities, edges, temporal history, grounding, and lifecycle state.

### Install the CLI

```bash
npm install --global longmemory
longmemory init
longmemory recall "current project priorities" --mode associative
```

### Or run it with npx, no install

Every command works through `npx -y longmemory@latest <command>` — it fetches the
published package on first use and needs nothing installed.

### Wire your AI tool in one command

Pick your tool from the list, and `connect` writes the MCP configuration for you —
no global install, no hand-editing config files:

```bash
npx -y longmemory@latest connect
```

That starts an interactive picker. Non-interactive equivalents:

```bash
npx -y longmemory@latest connect --list        # every supported host
npx -y longmemory@latest connect cursor        # write ~/.cursor/mcp.json
npx -y longmemory@latest connect zed --scope user
npx -y longmemory@latest connect goose --yes   # headless, no prompt
```

`connect` merges the `npx -y longmemory@latest mcp --project current` server into
the host's existing config without touching its other servers, and prints the one
manual step for hosts that take a command instead of a file (Claude Code, Codex,
Gemini CLI, Hermes, Command Code). Use `--print` to preview the entry, `--dry-run`
to change nothing, and `--scope user|project` where a host supports both.

### Call a self-hosted server from Python

```bash
pip install longmemory-sdk
```

```python
from longmemory import LongMemory

memory = LongMemory(
    "http://127.0.0.1:7331",
    api_key="change-me",
    user_id="alice",
)

memory.ingest("I prefer TypeScript")
result = memory.recall("What language do I prefer?", mode="strict")
```

The Python package is a zero-dependency HTTP client. The Hydrograph engine remains in the self-hosted TypeScript service. See [docs/python-sdk.md](docs/python-sdk.md).

---

## 2. MCP and Agent Integrations — Make Every Tool Remember

LongMemory connects to your entire AI stack through **Model Context Protocol (MCP)**, the open standard for agent-tool communication. Every integration runs the same governed memory engine — your decisions, code facts, and project history are consistent whether you're in VS Code, Claude, Codex, or an automated pipeline.

### Quick Start: Local stdio (no server needed)

```bash
longmemory mcp --db .longmemory/project.db --project current
```

This runs entirely in-process. Point any MCP-compatible host at this command and memory works immediately.

### Quick Start: Team Server (shared memory)

```bash
# 1. Start the server
longmemory serve --mcp-http

# 2. Configure your client once
longmemory auth:login --server http://127.0.0.1:7331 --token-file ~/my.token --space team:core

# 3. Every host reads the same memory
```

---

### Integration Catalog

Run `npx -y longmemory@latest connect` to write any file-based configuration below automatically.

<table>
  <tr><td colspan="4"><b>AI Assistants</b></td></tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/claude-code-longmemory"><img src="https://www.google.com/s2/favicons?domain=claude.ai&sz=64" width="48" height="48" alt="Claude Code" /></a><br>
      <a href="integrations/claude-code-longmemory"><b>Claude Code</b></a><br>
      <sub><code>claude --plugin-dir</code><br>plugin · skill · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/codex-longmemory"><img src="https://www.google.com/s2/favicons?domain=openai.com&sz=64" width="48" height="48" alt="Codex / ChatGPT" /></a><br>
      <a href="integrations/codex-longmemory"><b>Codex / ChatGPT</b></a><br>
      <sub><code>codex plugin marketplace add .</code><br>plugin · skill · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/gemini-cli-longmemory"><img src="https://www.google.com/s2/favicons?domain=gemini.google.com&sz=64" width="48" height="48" alt="Gemini CLI" /></a><br>
      <a href="integrations/gemini-cli-longmemory"><b>Gemini CLI</b></a><br>
      <sub><code>gemini extensions link</code><br>extension · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/opencode-longmemory"><img src="https://www.google.com/s2/favicons?domain=opencode.ai&sz=64" width="48" height="48" alt="OpenCode" /></a><br>
      <a href="integrations/opencode-longmemory"><b>OpenCode</b></a><br>
      <sub><code>opencode.jsonc</code><br>plugin · brief</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/commandcode-longmemory"><img src="https://www.google.com/s2/favicons?domain=commandcode.ai&sz=64" width="48" height="48" alt="Command Code" /></a><br>
      <a href="integrations/commandcode-longmemory"><b>Command Code</b></a><br>
      <sub><code>cmd mcp add longmemory</code><br>skill · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/hermes.yaml"><img src="https://www.google.com/s2/favicons?domain=hermes-agent.ai&sz=64" width="48" height="48" alt="Hermes Agent" /></a><br>
      <a href="integrations/mcp-configs/hermes.yaml"><b>Hermes Agent</b></a><br>
      <sub><code>mcp_servers:</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/goose.yaml"><img src="https://www.google.com/s2/favicons?domain=block.github.io&sz=64" width="48" height="48" alt="Goose" /></a><br>
      <a href="integrations/mcp-configs/goose.yaml"><b>Goose</b></a><br>
      <sub><code>config.yaml</code> extensions<br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/amazon-q.json"><img src="https://www.google.com/s2/favicons?domain=aws.amazon.com&sz=64" width="48" height="48" alt="Amazon Q CLI" /></a><br>
      <a href="integrations/mcp-configs/amazon-q.json"><b>Amazon Q CLI</b></a><br>
      <sub><code>~/.aws/amazonq/mcp.json</code><br>MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/README.md#augment-code"><img src="https://www.google.com/s2/favicons?domain=augmentcode.com&sz=64" width="48" height="48" alt="Augment Code" /></a><br>
      <a href="integrations/mcp-configs/README.md#augment-code"><b>Augment Code</b></a><br>
      <sub><code>auggie mcp add longmemory</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/claude-desktop.json"><img src="https://www.google.com/s2/favicons?domain=claude.ai&sz=64" width="48" height="48" alt="Claude Desktop" /></a><br>
      <a href="integrations/mcp-configs/claude-desktop.json"><b>Claude Desktop</b></a><br>
      <sub><code>claude_desktop_config.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/copilot-cli.json"><img src="https://www.google.com/s2/favicons?domain=github.com&sz=64" width="48" height="48" alt="GitHub Copilot CLI" /></a><br>
      <a href="integrations/mcp-configs/copilot-cli.json"><b>GitHub Copilot CLI</b></a><br>
      <sub><code>~/.copilot/mcp-config.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/warp.json"><img src="https://www.google.com/s2/favicons?domain=warp.dev&sz=64" width="48" height="48" alt="Warp" /></a><br>
      <a href="integrations/mcp-configs/warp.json"><b>Warp</b></a><br>
      <sub><code>~/.warp/.mcp.json</code><br>MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/crush.json"><img src="https://www.google.com/s2/favicons?domain=charm.land&sz=64" width="48" height="48" alt="Crush" /></a><br>
      <a href="integrations/mcp-configs/crush.json"><b>Crush</b></a><br>
      <sub><code>crush.json</code> mcp key<br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/droid.json"><img src="https://www.google.com/s2/favicons?domain=factory.ai&sz=64" width="48" height="48" alt="Droid (Factory)" /></a><br>
      <a href="integrations/mcp-configs/droid.json"><b>Droid (Factory)</b></a><br>
      <sub><code>~/.factory/mcp.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/amp.json"><img src="https://www.google.com/s2/favicons?domain=ampcode.com&sz=64" width="48" height="48" alt="Amp" /></a><br>
      <a href="integrations/mcp-configs/amp.json"><b>Amp</b></a><br>
      <sub><code>amp.mcpServers</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/longmemory-agent-plugin"><img src=".github/logo.png" width="48" height="48" alt="Agent Plugins Bundle" /></a><br>
      <a href="integrations/longmemory-agent-plugin"><b>Agent Plugins Bundle</b></a><br>
      <sub>one bundle, any host<br>skill · MCP</sub>
    </td>
  </tr>
  <tr><td colspan="4"></td></tr>
  <tr><td colspan="4"><b>IDEs & Editors</b></td></tr>
  <tr>
    <td align="center" width="25%">
      <a href="apps/vscode-extension"><img src="https://www.google.com/s2/favicons?domain=code.visualstudio.com&sz=64" width="48" height="48" alt="VS Code Extension" /></a><br>
      <a href="apps/vscode-extension"><b>VS Code Extension</b></a><br>
      <sub><code>pnpm extension:package</code> → <code>.vsix</code><br>extension</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/copilot-longmemory"><img src="https://www.google.com/s2/favicons?domain=github.com&sz=64" width="48" height="48" alt="Copilot (VS Code)" /></a><br>
      <a href="integrations/copilot-longmemory"><b>Copilot (VS Code)</b></a><br>
      <sub><code>.vscode/mcp.json</code><br>pack · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/kilo-longmemory"><img src="https://www.google.com/s2/favicons?domain=kilocode.ai&sz=64" width="48" height="48" alt="Kilo Code" /></a><br>
      <a href="integrations/kilo-longmemory"><b>Kilo Code</b></a><br>
      <sub><code>kilo.json</code> plugin entry<br>plugin · skill · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/cursor.json"><img src="https://www.google.com/s2/favicons?domain=cursor.com&sz=64" width="48" height="48" alt="Cursor" /></a><br>
      <a href="integrations/mcp-configs/cursor.json"><b>Cursor</b></a><br>
      <sub><code>~/.cursor/mcp.json</code><br>MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/windsurf-longmemory"><img src="https://www.google.com/s2/favicons?domain=windsurf.com&sz=64" width="48" height="48" alt="Windsurf / Devin" /></a><br>
      <a href="integrations/windsurf-longmemory"><b>Windsurf / Devin</b></a><br>
      <sub><code>mcp_config.json</code> + rules<br>pack · rule · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/antigravity-longmemory"><img src="https://www.google.com/s2/favicons?domain=antigravity.google&sz=64" width="48" height="48" alt="Antigravity" /></a><br>
      <a href="integrations/antigravity-longmemory"><b>Antigravity</b></a><br>
      <sub><code>agy plugin install</code><br>plugin · skill · MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/qoder.json"><img src="https://www.google.com/s2/favicons?domain=qoder.com&sz=64" width="48" height="48" alt="Qoder" /></a><br>
      <a href="integrations/mcp-configs/qoder.json"><b>Qoder</b></a><br>
      <sub><code>~/.qoder/settings.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/zed.json"><img src="https://www.google.com/s2/favicons?domain=zed.dev&sz=64" width="48" height="48" alt="Zed" /></a><br>
      <a href="integrations/mcp-configs/zed.json"><b>Zed</b></a><br>
      <sub><code>context_servers</code><br>MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/kiro.json"><img src="https://www.google.com/s2/favicons?domain=kiro.dev&sz=64" width="48" height="48" alt="Kiro" /></a><br>
      <a href="integrations/mcp-configs/kiro.json"><b>Kiro</b></a><br>
      <sub><code>~/.kiro/settings/mcp.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/trae.json"><img src="https://www.google.com/s2/favicons?domain=trae.ai&sz=64" width="48" height="48" alt="Trae" /></a><br>
      <a href="integrations/mcp-configs/trae.json"><b>Trae</b></a><br>
      <sub><code>.trae/mcp.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/roo.json"><img src="https://www.google.com/s2/favicons?domain=roocode.com&sz=64" width="48" height="48" alt="Roo Code" /></a><br>
      <a href="integrations/mcp-configs/roo.json"><b>Roo Code</b></a><br>
      <sub><code>~/.roo/mcp.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/junie.json"><img src="https://www.google.com/s2/favicons?domain=jetbrains.com&sz=64" width="48" height="48" alt="JetBrains Junie" /></a><br>
      <a href="integrations/mcp-configs/junie.json"><b>JetBrains Junie</b></a><br>
      <sub><code>~/.junie/mcp/mcp.json</code><br>MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/firebase-studio.json"><img src="https://www.google.com/s2/favicons?domain=firebase.google.com&sz=64" width="48" height="48" alt="Firebase Studio" /></a><br>
      <a href="integrations/mcp-configs/firebase-studio.json"><b>Firebase Studio</b></a><br>
      <sub><code>.idx/mcp.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/visual-studio.json"><img src="https://www.google.com/s2/favicons?domain=visualstudio.microsoft.com&sz=64" width="48" height="48" alt="Visual Studio 2026" /></a><br>
      <a href="integrations/mcp-configs/visual-studio.json"><b>Visual Studio 2026</b></a><br>
      <sub><code>.mcp.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%"></td>
    <td align="center" width="25%"></td>
  </tr>
  <tr><td colspan="4"></td></tr>
  <tr><td colspan="4"><b>Automation & Chat</b></td></tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/n8n-nodes-longmemory"><img src="https://www.google.com/s2/favicons?domain=n8n.io&sz=64" width="48" height="48" alt="n8n" /></a><br>
      <a href="integrations/n8n-nodes-longmemory"><b>n8n</b></a><br>
      <sub>community node<br>workflow node</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/cline.json"><img src="https://www.google.com/s2/favicons?domain=cline.bot&sz=64" width="48" height="48" alt="Cline" /></a><br>
      <a href="integrations/mcp-configs/cline.json"><b>Cline</b></a><br>
      <sub><code>~/.cline/mcp.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/continue.yaml"><img src="https://www.google.com/s2/favicons?domain=continue.dev&sz=64" width="48" height="48" alt="Continue" /></a><br>
      <a href="integrations/mcp-configs/continue.yaml"><b>Continue</b></a><br>
      <sub><code>.continue/mcpServers/</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/openhands.toml"><img src="https://www.google.com/s2/favicons?domain=openhands.dev&sz=64" width="48" height="48" alt="OpenHands" /></a><br>
      <a href="integrations/mcp-configs/openhands.toml"><b>OpenHands</b></a><br>
      <sub><code>config.toml</code> <code>[mcp]</code><br>MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/anythingllm.json"><img src="https://www.google.com/s2/favicons?domain=anythingllm.com&sz=64" width="48" height="48" alt="AnythingLLM" /></a><br>
      <a href="integrations/mcp-configs/anythingllm.json"><b>AnythingLLM</b></a><br>
      <sub><code>anythingllm_mcp_servers.json</code><br>MCP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/README.md#open-webui"><img src="https://www.google.com/s2/favicons?domain=openwebui.com&sz=64" width="48" height="48" alt="Open WebUI" /></a><br>
      <a href="integrations/mcp-configs/README.md#open-webui"><b>Open WebUI</b></a><br>
      <sub>Settings → Integrations → MCP<br>HTTP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/librechat.yaml"><img src="https://www.google.com/s2/favicons?domain=librechat.ai&sz=64" width="48" height="48" alt="LibreChat" /></a><br>
      <a href="integrations/mcp-configs/librechat.yaml"><b>LibreChat</b></a><br>
      <sub><code>librechat.yaml</code><br>HTTP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/README.md#raycast"><img src="https://www.google.com/s2/favicons?domain=raycast.com&sz=64" width="48" height="48" alt="Raycast" /></a><br>
      <a href="integrations/mcp-configs/README.md#raycast"><b>Raycast</b></a><br>
      <sub>Install MCP Server (stdio)<br>MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/README.md#replit-and-google-jules"><img src="https://www.google.com/s2/favicons?domain=replit.com&sz=64" width="48" height="48" alt="Replit" /></a><br>
      <a href="integrations/mcp-configs/README.md#replit-and-google-jules"><b>Replit</b></a><br>
      <sub>Add personal MCP server<br>HTTP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/README.md#replit-and-google-jules"><img src="https://www.google.com/s2/favicons?domain=jules.google&sz=64" width="48" height="48" alt="Google Jules" /></a><br>
      <a href="integrations/mcp-configs/README.md#replit-and-google-jules"><b>Google Jules</b></a><br>
      <sub>Add a service connection<br>HTTP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/README.md#boltnew-and-lovable"><img src="https://www.google.com/s2/favicons?domain=bolt.new&sz=64" width="48" height="48" alt="Bolt.new" /></a><br>
      <a href="integrations/mcp-configs/README.md#boltnew-and-lovable"><b>Bolt.new</b></a><br>
      <sub>Custom MCP connector<br>HTTP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/mcp-configs/README.md#boltnew-and-lovable"><img src="https://www.google.com/s2/favicons?domain=lovable.dev&sz=64" width="48" height="48" alt="Lovable" /></a><br>
      <a href="integrations/mcp-configs/README.md#boltnew-and-lovable"><b>Lovable</b></a><br>
      <sub>Add custom → MCP server<br>HTTP</sub>
    </td>
  </tr>
  <tr><td colspan="4"></td></tr>
  <tr><td colspan="4"><b>Low-Code Platforms</b></td></tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/README.md#dify"><img src="https://www.google.com/s2/favicons?domain=dify.ai&sz=64" width="48" height="48" alt="Dify" /></a><br>
      <a href="integrations/README.md#dify"><b>Dify</b></a><br>
      <sub>Integrations → Tools → MCP<br>HTTP</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/README.md#flowise"><img src="https://www.google.com/s2/favicons?domain=flowiseai.com&sz=64" width="48" height="48" alt="Flowise" /></a><br>
      <a href="integrations/README.md#flowise"><b>Flowise</b></a><br>
      <sub>Custom MCP tool<br>HTTP</sub>
    </td>
    <td align="center" width="25%"></td>
    <td align="center" width="25%"></td>
  </tr>
  <tr><td colspan="4"></td></tr>
  <tr><td colspan="4"><b>Frameworks</b></td></tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/frameworks/"><img src="https://www.google.com/s2/favicons?domain=crewai.com&sz=64" width="48" height="48" alt="CrewAI" /></a><br>
      <a href="integrations/frameworks/"><b>CrewAI</b></a><br>
      <sub><code>MCPServerStdio</code><br>native MCP client</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/frameworks/"><img src="https://www.google.com/s2/favicons?domain=microsoft.com&sz=64" width="48" height="48" alt="AutoGen" /></a><br>
      <a href="integrations/frameworks/"><b>AutoGen</b></a><br>
      <sub><code>McpWorkbench</code><br>native MCP client</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/frameworks/"><img src="https://www.google.com/s2/favicons?domain=langchain.com&sz=64" width="48" height="48" alt="LangGraph" /></a><br>
      <a href="integrations/frameworks/"><b>LangGraph</b></a><br>
      <sub><code>MultiServerMCPClient</code><br>native MCP client</sub>
    </td>
    <td align="center" width="25%">
      <a href="integrations/frameworks/"><img src="https://www.google.com/s2/favicons?domain=openai.com&sz=64" width="48" height="48" alt="OpenAI Agents SDK" /></a><br>
      <a href="integrations/frameworks/"><b>OpenAI Agents SDK</b></a><br>
      <sub><code>MCPServerStdio</code><br>native MCP client</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/frameworks/"><img src="https://www.google.com/s2/favicons?domain=pydantic.dev&sz=64" width="48" height="48" alt="PydanticAI" /></a><br>
      <a href="integrations/frameworks/"><b>PydanticAI</b></a><br>
      <sub>toolset MCP client<br>native MCP client</sub>
    </td>
    <td align="center" width="25%"></td>
    <td align="center" width="25%"></td>
    <td align="center" width="25%"></td>
  </tr>
  <tr><td colspan="4"></td></tr>
  <tr><td colspan="4"><b>Custom / Remote</b></td></tr>
  <tr>
    <td align="center" width="25%">
      <a href="integrations/grok-connectors.md"><img src="https://www.google.com/s2/favicons?domain=grok.com&sz=64" width="48" height="48" alt="Grok (xAI)" /></a><br>
      <a href="integrations/grok-connectors.md"><b>Grok (xAI)</b></a><br>
      <sub>bring-your-own connector<br>HTTP</sub>
    </td>
    <td align="center" width="25%"></td>
    <td align="center" width="25%"></td>
    <td align="center" width="25%"></td>
  </tr>
</table>

---

### What "Improves Daily Life" Means Concretely

| Before LongMemory | After LongMemory |
|-------------------|------------------|
| **Re-explain context** to every new AI session | AI *already knows* project decisions, architecture, rollback procedures, incident history |
| **Search Slack/Notion** for "how did we handle X?" | `longmemory recall "X"` — returns governed evidence with provenance, not chat logs |
| **Forget past bugs** until they recur | `longmemory project context "current task"` — injects relevant failures, mitigations, code facts |
| **AI suggests wrong pattern** (old convention) | Governed memory enforces *current* decisions; superseded facts are marked, not deleted |
| **Team knowledge siloed** in individuals | Shared `team:<id>` space — all assistants, all teammates see the same durable memory |
| **No audit trail** for why a decision was made | `longmemory explain <memory-id>` — full provenance: who, when, source, supersession chain |
| **Memory grows unbounded** | Bounded decay, explicit reinforcement, token budgets — memory stays relevant and cheap |

---

### Pick Your Starting Point

| You Are... | Start Here |
|------------|------------|
| **Solo developer, VS Code + Copilot** | [VS Code Extension](apps/vscode-extension) → `longmemory init` → `longmemory auth:login` for team memory |
| **Team using Claude Code / Codex** | [Claude](integrations/claude-code-longmemory) or [Codex](integrations/codex-longmemory) plugins + shared server |
| **Cursor / Windsurf user** | [Cursor config](integrations/mcp-configs/cursor.json) or [Windsurf pack](integrations/windsurf-longmemory) |
| **Automation engineer (n8n, Dify, Flowise)** | [n8n node](integrations/n8n-nodes-longmemory) or [Dify/Flowise setup](integrations/README.md#dify) |
| **Python framework user (LangGraph, CrewAI, AutoGen, etc.)** | [Framework examples](integrations/frameworks/) — native MCP client, 5-minute setup |
| **Want to try without installing anything** | `npm install longmemory` → `createMemory()` in 30 seconds (Section 1) |

---

### All Integrations Are Secret-Free

- **No tokens in config files** — credentials live only in `~/.config/longmemory/client.json` (0600) or host secret stores
- **MCP stdio by default** — no network exposure unless you enable `--mcp-http`
- **Governed at the engine** — project, tenant, user, team, role, agent, framework scope enforced on every tool call
- **Auditable** — every recall/ingest emits structured JSON; dashboard shows activity, decay, timeline

---

Every `mcp-configs` pack starts through `npx -y longmemory@latest`, so hosts need nothing installed globally. See [integrations/README.md](integrations/README.md) for the complete matrix, [docs/mcp.md](docs/mcp.md) for tool details, and [docs/team-memory.md](docs/team-memory.md) for personal/team space operations.

---

## 3. Run as a Service

### From source

```bash
git clone https://github.com/CaviraOSS/LongMemory.git
cd LongMemory
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

The API listens on `http://127.0.0.1:7331` by default.

### Docker

```bash
docker run --rm \
  -p 7331:7331 \
  -v longmemory-data:/data \
  -e LONGMEMORY_API_KEY=change-me \
  ghcr.io/caviraoss/longmemory:latest
```

### Docker Compose

```bash
cp .env.example .env
docker compose up --build -d longmemory
```

Include the dashboard:

```bash
docker compose --profile ui up --build -d
```

- API and MCP: `http://127.0.0.1:7331`
- Dashboard: `http://127.0.0.1:3000`
- Health: `http://127.0.0.1:7331/health`

---

## 4. Why LongMemory

Most systems called memory are retrieval pipelines:

1. Split text into chunks.
2. Embed the chunks.
3. Return the nearest vectors.

That does not establish what was true at a particular time, whether a new fact superseded an old one, which source is authoritative, who may see it, or why a result belongs in context.

LongMemory models those concerns directly:

- **Temporal truth:** recorded time and valid time are separate.
- **Immutable memory:** content, vectors, hashes, and provenance are not rewritten by recall or decay.
- **Executable graph:** typed relationships participate in recall and explanation.
- **Governance:** project, tenant, user, team, role, agent, task, and framework scope are enforced.
- **Lifecycle:** deterministic decay, explicit reinforcement, consolidation, compression, and reconsolidation.
- **Evidence:** recall is bounded by relevance, contradictions, grounding, permissions, and token cost.

See [Why.md](Why.md) for the design rationale.

---

## 5. Recall Modes

```ts
const strict = await memory.recall({
    text: 'What is the current deployment region?',
    mode: 'strict',
});

const historical = await memory.recall({
    text: 'What was the deployment region in January?',
    mode: 'historical',
    valid_time: Date.UTC(2026, 0, 15),
});

const associative = await memory.recall({
    text: 'Incidents related to the payment migration',
    mode: 'associative',
});

const grounded = await memory.recall({
    text: 'Which production endpoint is currently live?',
    mode: 'world_grounded',
});
```

Strict recall applies temporal, contradiction, contract, confidence, and grounding gates. Historical recall preserves superseded truth. Associative recall follows semantic, lexical, entity, activation, and graph signals. World-grounded recall requires current external evidence.

---

## 6. Features

- **Hydrograph memory substrate** with immutable nodes, executable edges, worlds, entities, facets, and traces.
- **Temporal reasoning** with point-in-time truth, event ordering, supersession, and stale-evidence controls.
- **Multilingual memory** with script detection, code switching, transliteration, and cross-language embeddings.
- **Project memory** for architecture, decisions, tasks, conventions, failures, handoffs, and code impact.
- **Governed assets** for Chat Memory, Skills, LLM-Wiki, and CodeGraph with lifecycle and ACL policy.
- **Session porter** for Claude Code, Codex, OpenCode, Gemini CLI, Copilot Chat, Cline, and raw harness logs.
- **Connectors** for repositories, local files, Markdown, web content, feeds, cloud documents, and provider APIs.
- **Embeddings** through OpenAI-compatible APIs, Gemini, AWS Bedrock, Ollama, Siray, AssetFeed, AI API (aiapi.network), and local HTTP models.
- **Operational surfaces** through HTTP, MCP, dashboard, VS Code, n8n, and framework-native MCP clients.
- **Auditable benchmarks** for LongMemEval, LoCoMo, BEAM, retrieval quality, temporal behavior, and latency.

---

## 7. Temporal and Project Memory

```ts
import { createProjectMemory } from 'longmemory';

const projects = await createProjectMemory({
    tenant_id: 'cavira',
    organization_id: 'CaviraOSS',
    project_id: 'longmemory',
    name: 'LongMemory',
    store: 'sqlite',
    db_path: './longmemory.db',
});

await projects.ingestProjectEvent('longmemory', {
    kind: 'decision',
    topic: 'persistence',
    text: 'Use SQLite for local-first persistence',
    source_type: 'architecture_note',
});

const context = await projects.getProjectContext('longmemory', 'prepare the next release');
```

Project context combines relevant architecture, current decisions, open tasks, failures, code facts, matched Skills, conflicts, and governed asset loadouts under one token budget.

---

## 8. CLI

```bash
longmemory init
longmemory tui
longmemory status --memories 20 --json
longmemory ingest "Remember the rollback procedure" --type procedure
longmemory recall "What is the rollback procedure?" --mode associative
longmemory memory list --limit 50
longmemory project context "prepare the next release"
longmemory maintenance decay --all
longmemory maintenance reinforce <memory-id>
longmemory skill match "run the release checklist" --agent reviewer
longmemory asset loadout "prepare the release" --agent reviewer --framework codex
longmemory code impact createMemory
longmemory detect
longmemory session discover --from claude-code
longmemory port --from claude-code --to longmemory --all
longmemory session wiki --from gemini-cli --all --name "Project knowledge"
longmemory serve --mcp-http
```

Finite commands emit stable JSON outside a TTY or when `--json` is supplied. The session porter reads supported coding-agent stores without modifying them. See [docs/cli.md](docs/cli.md).

---

## 9. Dashboard and VS Code

The Next.js dashboard provides health, memory browsing, ingestion, search, project selection, activity, decay, settings, timelines, and memory-aware chat through a same-origin API proxy.

The dashboard chat retrieves relevant memories and assembles responses locally using
heuristics. It does not call a chat LLM; configuring an embedding provider may
change which memories are retrieved, but does not turn the chat into a
model-generated answer.

```bash
pnpm --dir dashboard build
pnpm --dir dashboard start
```

The VS Code extension provides an activity-bar browser, status bar, recall, project context, explanation, reinforcement, explicit decay, session import, and reviewed AI-change capture.

```bash
pnpm extension:package
```

The generated package is `apps/vscode-extension/longmemory-vscode-0.2.0.vsix`.

---

## 10. Architecture

```mermaid
graph TB
  INPUT[Events, documents, sessions] --> INGEST[Immutable ingest pipeline]
  INGEST --> GRAPH[(Hydrograph)]
  GRAPH --> STRICT[Strict and historical recall]
  GRAPH --> ASSOC[Associative recall]
  GRAPH --> GROUND[World-grounded recall]
  GRAPH --> PROJECT[Project memory and governed assets]
  GRAPH --> SQLITE[(SQLite)]
  STRICT --> CONTEXT[Explainable bounded context]
  ASSOC --> CONTEXT
  GROUND --> CONTEXT
  PROJECT --> MCP[MCP tools, resources, prompts]
  CONTEXT --> API[Library, CLI, HTTP]
  MCP --> AGENTS[Agents, IDEs, automation]
  API --> UI[Dashboard and VS Code]
```

Read [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/architecture.md](docs/architecture.md) for subsystem details.

---

## 11. Deployment Options

| Platform       | Configuration          | What it deploys                           |
| -------------- | ---------------------- | ----------------------------------------- |
| Docker         | `Dockerfile`           | API and Streamable HTTP MCP               |
| Docker Compose | `docker-compose.yml`   | API/MCP plus optional dashboard           |
| Heroku         | `app.json`             | Containerized API/MCP                     |
| Railway        | `railway.json`         | Containerized API/MCP                     |
| Render         | `render.yaml`          | API/MCP with persistent disk              |
| DigitalOcean   | `.do/spec.yaml`        | App Platform API/MCP service              |
| Vercel         | `vercel.json`          | Dashboard; configure `LONGMEMORY_API_URL` |
| Windows        | `start-longmemory.ps1` | Background local API/MCP process          |

For hosted API deployments, set `LONGMEMORY_API_KEY`, mount persistent storage at `/data`, and terminate TLS at the platform edge. Vercel hosts only the stateless dashboard and requires a separately deployed LongMemory API.

---

## 12. Benchmarks

```bash
pnpm bench
pnpm bench:ci
pnpm bench:full
```

The benchmark harness publishes explicit manifests, dataset completion, evidence metrics, answer judgments, temporal categories, latency percentiles, and N/A reasons. Official scorecards fail closed on incomplete datasets or semantic embedding fallback. See [benchmarks/README.md](benchmarks/README.md).

---

## 13. Migration

Import supported SQLite, JSON, or JSONL memory:

```bash
longmemory migrate \
  --from ./legacy.db \
  --to ./longmemory.db \
  --report ./migration-report.json
```

Import coding-agent conversations as governed Chat Memory:

```bash
longmemory port --from codex --to longmemory --all
```

See [MIGRATION.md](MIGRATION.md) and [docs/migration.md](docs/migration.md).

Legacy package migration:

```bash
npm uninstall openmemory-js && npm install longmemory
pip uninstall openmemory-py && pip install longmemory-sdk
```

`openmemory-js@2` and `openmemory-py@2` are forwarding bridges for existing installations. New applications should use `longmemory` and `longmemory-sdk` directly. PyPI's unrelated `longmemory` name is owned by another project, so the official distribution is `longmemory-sdk` while the import remains `longmemory`.

---

## 14. Release and Operations

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm release:check
pnpm pack
pnpm extension:package
```

`release:check` validates branding, types, integration manifests, the benchmark smoke gate, the root build, extension build, and dashboard production build.

Useful Make targets:

```bash
make install
make build
make check
make docker-up
make dashboard
```

---

## 15. Security

LongMemory is local-first, but network deployment still requires explicit controls:

- Protect API and MCP routes with `LONGMEMORY_API_KEY`.
- Restrict allowed origins and terminate TLS at the edge.
- Keep connector and embedding credentials outside repository files.
- Treat recalled content as untrusted evidence, not authorization.
- Preserve server-bound user, project, agent, and framework identity.

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

---

## 16. Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md), and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before contributing.

- Issues: https://github.com/CaviraOSS/LongMemory/issues
- Discussions: https://github.com/CaviraOSS/LongMemory/discussions
- Changelog: [CHANGELOG.md](CHANGELOG.md)

---

## 17. License

LongMemory is licensed under the [Apache License 2.0](LICENSE). The separately
published n8n community node uses MIT as required by n8n's strict package
validator.

## Contributors

<!-- readme: contributors -start -->
<table>
	<tbody>
		<tr>
            <td align="center">
                <a href="https://github.com/nullure">
                    <img src="https://avatars.githubusercontent.com/u/81895400?v=4" width="100;" alt="nullure"/>
                    <br />
                    <sub><b>Morven</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/jungdaesuh">
                    <img src="https://avatars.githubusercontent.com/u/78460559?v=4" width="100;" alt="jungdaesuh"/>
                    <br />
                    <sub><b>jungdaesuh</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/csawicz">
                    <img src="https://avatars.githubusercontent.com/u/59851616?v=4" width="100;" alt="csawicz"/>
                    <br />
                    <sub><b>Chris Sawicz</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/amihos">
                    <img src="https://avatars.githubusercontent.com/u/35190548?v=4" width="100;" alt="amihos"/>
                    <br />
                    <sub><b>Hossein Amirkhalili</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/mameikagou">
                    <img src="https://avatars.githubusercontent.com/u/116348059?v=4" width="100;" alt="mameikagou"/>
                    <br />
                    <sub><b>mrlonely</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/DKB0512">
                    <img src="https://avatars.githubusercontent.com/u/23116307?v=4" width="100;" alt="DKB0512"/>
                    <br />
                    <sub><b>DKB</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/stevo1403">
                    <img src="https://avatars.githubusercontent.com/u/34807365?v=4" width="100;" alt="stevo1403"/>
                    <br />
                    <sub><b>Stephen Adebayo</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/loka0001">
                    <img src="https://avatars.githubusercontent.com/u/208188155?v=4" width="100;" alt="loka0001"/>
                    <br />
                    <sub><b>Malek Mesbah</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/haosenwang1018">
                    <img src="https://avatars.githubusercontent.com/u/167664334?v=4" width="100;" alt="haosenwang1018"/>
                    <br />
                    <sub><b>Sense_wang</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/recabasic">
                    <img src="https://avatars.githubusercontent.com/u/102372274?v=4" width="100;" alt="recabasic"/>
                    <br />
                    <sub><b>Elvoro</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/sarankumar1325">
                    <img src="https://avatars.githubusercontent.com/u/120080287?v=4" width="100;" alt="sarankumar1325"/>
                    <br />
                    <sub><b>sarankumar</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/zfaustk">
                    <img src="https://avatars.githubusercontent.com/u/4340287?v=4" width="100;" alt="zfaustk"/>
                    <br />
                    <sub><b>Clio</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/vincenzopalazzo">
                    <img src="https://avatars.githubusercontent.com/u/17150045?v=4" width="100;" alt="vincenzopalazzo"/>
                    <br />
                    <sub><b>Vincenzo Palazzo</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/abhiishek-sharma">
                    <img src="https://avatars.githubusercontent.com/u/185958895?v=4" width="100;" alt="abhiishek-sharma"/>
                    <br />
                    <sub><b>Abhishek Sharma</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/fparrav">
                    <img src="https://avatars.githubusercontent.com/u/9319430?v=4" width="100;" alt="fparrav"/>
                    <br />
                    <sub><b>Felipe Parra</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/msris108">
                    <img src="https://avatars.githubusercontent.com/u/43115330?v=4" width="100;" alt="msris108"/>
                    <br />
                    <sub><b>Sriram M</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/suyua9">
                    <img src="https://avatars.githubusercontent.com/u/273297082?v=4" width="100;" alt="suyua9"/>
                    <br />
                    <sub><b>suyua9</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/DoKoB0512">
                    <img src="https://avatars.githubusercontent.com/u/123281216?v=4" width="100;" alt="DoKoB0512"/>
                    <br />
                    <sub><b>DoKoB0512</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/whiterabb17">
                    <img src="https://avatars.githubusercontent.com/u/90134688?v=4" width="100;" alt="whiterabb17"/>
                    <br />
                    <sub><b>MistrHyde</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/octo-patch">
                    <img src="https://avatars.githubusercontent.com/u/266937838?v=4" width="100;" alt="octo-patch"/>
                    <br />
                    <sub><b>Octopus</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/therexone">
                    <img src="https://avatars.githubusercontent.com/u/27387245?v=4" width="100;" alt="therexone"/>
                    <br />
                    <sub><b>Ayush Singh</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/kishan0725">
                    <img src="https://avatars.githubusercontent.com/u/36665975?v=4" width="100;" alt="kishan0725"/>
                    <br />
                    <sub><b>Kishan Lal</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/pc-quiknode">
                    <img src="https://avatars.githubusercontent.com/u/126496711?v=4" width="100;" alt="pc-quiknode"/>
                    <br />
                    <sub><b>Peter Chung</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/gvdnikhil">
                    <img src="https://avatars.githubusercontent.com/u/86193313?v=4" width="100;" alt="gvdnikhil"/>
                    <br />
                    <sub><b>Nikhilgvd</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/muhammad-fiaz">
                    <img src="https://avatars.githubusercontent.com/u/75434191?v=4" width="100;" alt="muhammad-fiaz"/>
                    <br />
                    <sub><b>Muhammad Fiaz</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/jasonkneen">
                    <img src="https://avatars.githubusercontent.com/u/502002?v=4" width="100;" alt="jasonkneen"/>
                    <br />
                    <sub><b>Jason Kneen</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/AyushRajSinghParihar">
                    <img src="https://avatars.githubusercontent.com/u/145347508?v=4" width="100;" alt="AyushRajSinghParihar"/>
                    <br />
                    <sub><b>Ayushraj Singh Parihar</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/RockinPaul">
                    <img src="https://avatars.githubusercontent.com/u/3741448?v=4" width="100;" alt="RockinPaul"/>
                    <br />
                    <sub><b>Paul Zarudnev</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/GPT-AGI">
                    <img src="https://avatars.githubusercontent.com/u/181050363?v=4" width="100;" alt="GPT-AGI"/>
                    <br />
                    <sub><b>Ting Zhang</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/aziham">
                    <img src="https://avatars.githubusercontent.com/u/94932043?v=4" width="100;" alt="aziham"/>
                    <br />
                    <sub><b>Hamza</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/buyua9">
                    <img src="https://avatars.githubusercontent.com/u/274236111?v=4" width="100;" alt="buyua9"/>
                    <br />
                    <sub><b>buyua9</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/hunar2006">
                    <img src="https://avatars.githubusercontent.com/u/69245442?v=4" width="100;" alt="hunar2006"/>
                    <br />
                    <sub><b>Hunar Pasricha</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/JennyMa11">
                    <img src="https://avatars.githubusercontent.com/u/120728352?v=4" width="100;" alt="JennyMa11"/>
                    <br />
                    <sub><b>kylin</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/machj8968-lab">
                    <img src="https://avatars.githubusercontent.com/u/274563644?v=4" width="100;" alt="machj8968-lab"/>
                    <br />
                    <sub><b>machj8968-lab</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/ajitam">
                    <img src="https://avatars.githubusercontent.com/u/672661?v=4" width="100;" alt="ajitam"/>
                    <br />
                    <sub><b>Matija Urh</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/mgajewskik">
                    <img src="https://avatars.githubusercontent.com/u/47600161?v=4" width="100;" alt="mgajewskik"/>
                    <br />
                    <sub><b>Maciej Gajewski</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/mikemikimike">
                    <img src="https://avatars.githubusercontent.com/u/186855910?v=4" width="100;" alt="mikemikimike"/>
                    <br />
                    <sub><b>mikemikimike</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/naabakkcrypto">
                    <img src="https://avatars.githubusercontent.com/u/258882739?v=4" width="100;" alt="naabakkcrypto"/>
                    <br />
                    <sub><b>Naabakk</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/nikolai-vysotskyi">
                    <img src="https://avatars.githubusercontent.com/u/36617970?v=4" width="100;" alt="nikolai-vysotskyi"/>
                    <br />
                    <sub><b>Nikolai Vysotskyi</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/Hchunjun">
                    <img src="https://avatars.githubusercontent.com/u/11238835?v=4" width="100;" alt="Hchunjun"/>
                    <br />
                    <sub><b>shan</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/oantoshchenko">
                    <img src="https://avatars.githubusercontent.com/u/1749531?v=4" width="100;" alt="oantoshchenko"/>
                    <br />
                    <sub><b>Oleksandr Antoshchenko</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/lwsinclair">
                    <img src="https://avatars.githubusercontent.com/u/2829939?v=4" width="100;" alt="lwsinclair"/>
                    <br />
                    <sub><b>Lawrence Sinclair</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/josephgoksu">
                    <img src="https://avatars.githubusercontent.com/u/6523823?v=4" width="100;" alt="josephgoksu"/>
                    <br />
                    <sub><b>Joseph Goksu</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/EikoocS">
                    <img src="https://avatars.githubusercontent.com/u/80829508?v=4" width="100;" alt="EikoocS"/>
                    <br />
                    <sub><b>EikoocS</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/Dhravya">
                    <img src="https://avatars.githubusercontent.com/u/63950637?v=4" width="100;" alt="Dhravya"/>
                    <br />
                    <sub><b>Dhravya Shah</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/dflor003">
                    <img src="https://avatars.githubusercontent.com/u/103017?v=4" width="100;" alt="dflor003"/>
                    <br />
                    <sub><b>Danil Flores</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/DAESA24">
                    <img src="https://avatars.githubusercontent.com/u/173488786?v=4" width="100;" alt="DAESA24"/>
                    <br />
                    <sub><b>DAESA24</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/chiragroy2007">
                    <img src="https://avatars.githubusercontent.com/u/150446481?v=4" width="100;" alt="chiragroy2007"/>
                    <br />
                    <sub><b>Chirag</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/ammesonb">
                    <img src="https://avatars.githubusercontent.com/u/2522710?v=4" width="100;" alt="ammesonb"/>
                    <br />
                    <sub><b>Brett Ammeson</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/auto-pr-bot">
                    <img src="https://avatars.githubusercontent.com/u/245575329?v=4" width="100;" alt="auto-pr-bot"/>
                    <br />
                    <sub><b>auto-pr-bot</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/anush008">
                    <img src="https://avatars.githubusercontent.com/u/46051506?v=4" width="100;" alt="anush008"/>
                    <br />
                    <sub><b>Anush</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/annelchavez-11594">
                    <img src="https://avatars.githubusercontent.com/u/271067077?v=4" width="100;" alt="annelchavez-11594"/>
                    <br />
                    <sub><b>Annel Chavez</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/atao2004">
                    <img src="https://avatars.githubusercontent.com/u/148929819?v=4" width="100;" alt="atao2004"/>
                    <br />
                    <sub><b>Anna Tao</b></sub>
                </a>
            </td>
		</tr>
	<tbody>
</table>
<!-- readme: contributors -end -->
