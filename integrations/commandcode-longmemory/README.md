<!--
     __                      __  ___
    / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
   / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
  / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
 /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/

 cavira oss (c) 2026  -  nullure (c) 2026
 ==========================================================
 file  : integrations/commandcode-longmemory/README.md
 usage : configures the LongMemory commandcode-longmemory integration
-->

# LongMemory for Command Code

Durable personal and team memory for Command Code: the stdio MCP server plus the
shared LongMemory skill. Command Code fully implements the Agent Skills open
standard, so the same skill drops into `~/.commandcode/skills/` or
`.commandcode/skills/` with no changes.

## Prerequisite

Install the `longmemory` CLI, then either keep local mode or point it at a
server:

```bash
longmemory auth login --server https://memory.example.com
```

`auth login` writes the bearer token to `~/.config/longmemory/client.json` with
`0600` permissions. The MCP server reads that file, so no credential belongs in
this directory or in the Command Code configuration.

## Add the MCP server

```bash
cmd mcp add longmemory -- longmemory mcp --project current
```

The default scope is per-project private. Pass `--scope user` to make LongMemory
available in every project, or `--scope project` to write a shareable
`.mcp.json` into the repository root (use `mcp.json` in this folder as its
contents). Verify with `cmd mcp list`, then `/mcp` inside a session.

## Add the skill

```bash
cp -r skills/longmemory ~/.commandcode/skills/
```

For one project only, copy it into `.commandcode/skills/` instead. Command Code
also discovers the skill from `.agents/skills/` if that is where you keep
skills. Invoke it with `/longmemory`, or rely on automatic activation when a
task matches its description.

## Verification

- `cmd mcp get longmemory` shows the server connected.
- `/mcp` lists the `longmemory_*` tools.
- `/longmemory` opens the skill.
- `longmemory status` reports the local database and scope.
