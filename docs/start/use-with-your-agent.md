---
title: Use suss with your coding agent
description: Paste one prompt into Claude Code, Cursor, Codex, Windsurf, Antigravity or another coding agent, or point it at suss.sh/setup.md, and it sets suss up, runs a first check and tells you what paired. Then the agent asks what a route returns, what writes a table and what calls a function, from the working tree as it is now.
---

# Use suss with your coding agent

With suss connected, your agent asks what calls a route, what writes a table or what a handler returns before it edits one, and gets each answer with a file and a line.

suss works the answer out from your working tree as it is now, without using AI. The agent gets the same answer you would get from the shell.

Paste this prompt into your coding agent and it sets suss up in the repository. It installs the CLI, runs one check, connects suss to the agent, adds a workflow that comments on each pull request, and tells you which boundaries paired and which didn't.

Pick the tab for the agent you use. Only the step that connects suss to the agent changes from one tab to the next.

<!-- suss:prompt fixture=supervisor-orders -->

<AgentPrompts>

<AgentPrompt agent="Claude Code" description="Claude Code installs the CLI, runs one check, and adds the suss plugin, which checks each edit it makes.">

```md
<!--@include: ./agentSetupPrompt.txt#setup-->

<!--@include: ./agentSetupPrompt.txt#claude-code-->

<!--@include: ./agentSetupPrompt.txt#ci-->

<!--@include: ./agentSetupPrompt.txt#report-->
```

</AgentPrompt>

<AgentPrompt agent="Cursor" description="Cursor installs the CLI, runs one check, adds the suss MCP server, and writes a project rule that says when to use it.">

```md
<!--@include: ./agentSetupPrompt.txt#setup-->

<!--@include: ./agentSetupPrompt.txt#cursor-->

<!--@include: ./agentSetupPrompt.txt#ci-->

<!--@include: ./agentSetupPrompt.txt#report-->
```

</AgentPrompt>

<AgentPrompt agent="Codex" description="Codex installs the CLI, runs one check, adds the suss MCP server, and writes a section in AGENTS.md that says when to use it.">

```md
<!--@include: ./agentSetupPrompt.txt#setup-->

<!--@include: ./agentSetupPrompt.txt#codex-->

<!--@include: ./agentSetupPrompt.txt#ci-->

<!--@include: ./agentSetupPrompt.txt#report-->
```

</AgentPrompt>

<AgentPrompt agent="Windsurf" description="Windsurf, now Devin Desktop, installs the CLI, runs one check, adds the suss MCP server, and writes a section in AGENTS.md that says when to use it.">

```md
<!--@include: ./agentSetupPrompt.txt#setup-->

<!--@include: ./agentSetupPrompt.txt#windsurf-->

<!--@include: ./agentSetupPrompt.txt#ci-->

<!--@include: ./agentSetupPrompt.txt#report-->
```

</AgentPrompt>

<AgentPrompt agent="Antigravity" description="Antigravity installs the CLI, runs one check, and adds a project plugin under .agents/plugins/suss/ with the MCP server and suss rules.">

```md
<!--@include: ./agentSetupPrompt.txt#setup-->

<!--@include: ./agentSetupPrompt.txt#antigravity-->

<!--@include: ./agentSetupPrompt.txt#ci-->

<!--@include: ./agentSetupPrompt.txt#report-->
```

</AgentPrompt>

<AgentPrompt agent="Other agent" description="Your agent installs the CLI, runs one check, adds the suss MCP server, and writes a section in its instructions that says when to use it.">

```md
<!--@include: ./agentSetupPrompt.txt#setup-->

<!--@include: ./agentSetupPrompt.txt#other-->

<!--@include: ./agentSetupPrompt.txt#ci-->

<!--@include: ./agentSetupPrompt.txt#report-->
```

</AgentPrompt>

</AgentPrompts>

## How it works

Every tab is also in one file at [suss.sh/setup.md](https://suss.sh/setup.md), with step 4 written out for each agent. You can tell any agent "Set up suss in this repo by following suss.sh/setup.md" instead of pasting. Open it first if you want to read what the agent will do.

The step that connects suss to the agent depends on the agent:

| Agent | What the prompt adds |
|---|---|
| Claude Code | [The suss plugin](/guides/supervise-an-agent), which starts the MCP server described below and checks each edit the agent makes. |
| Cursor | The MCP server in the project's config ([Cursor](https://cursor.com/docs/context/mcp)), and a short suss section in a project rule ([Cursor rules](https://cursor.com/docs/context/rules)). |
| Codex | The MCP server in the project's config ([Codex](https://learn.chatgpt.com/docs/extend/mcp)), and a short suss section in [Codex `AGENTS.md`](https://learn.chatgpt.com/docs/agent-configuration/agents-md). |
| Windsurf | The MCP server in the project's config ([Devin Desktop](https://docs.devin.ai/desktop/cascade/mcp), which is what Windsurf is called now), and a short suss section in `AGENTS.md`. |
| Antigravity | A project plugin under `.agents/plugins/suss/` with `plugin.json`, `mcp_config.json` (gitignored) and `rules/AGENTS.md`. |
| Other agent | The MCP server, and a short suss section in the instructions the agent reads. This tab is for any other agent that can start an MCP server. |

When the repository uses GitHub Actions, the prompt also adds the workflow from [Run suss in CI](/guides/ci-integration), which posts what each pull request changes about each boundary as a comment.

`suss init` asks before it writes `suss.json` or updates agent instruction files, and an agent has no way to answer. The prompt runs `suss init --write` instead.

That prints what `init` found, writes `suss.json`, and writes the suss section into the repository's instruction files without asking. If your repository already has a `suss.json`, `init` keeps your file, refreshes the instruction files, and the agent tells you it kept `suss.json`.

When the run doesn't pair any boundaries, the agent stops and tells you suss didn't compare anything. A report without findings looks the same when both sides agreed and when suss didn't compare anything, and [Troubleshooting](/guides/fix-an-empty-run) goes through the causes.

## Manual setup

Add this to the host's MCP config and point it at the project:

```json
{
  "mcpServers": {
    "suss": {
      "command": "npx",
      "args": ["-y", "@suss/mcp", "/path/to/project"]
    }
  }
}
```

| Host | Where it reads the block |
|---|---|
| Claude Code | `.mcp.json` at the repository root |
| Cursor | `.cursor/mcp.json` |
| Antigravity | `.agents/plugins/suss/mcp_config.json` (per project) or `~/.gemini/config/mcp_config.json` (global) |

Both take that block unchanged. If you drop the path argument, the server reads whichever directory the host started it in. Keep the path argument in a global MCP config when your host can start in your home directory, because the server watches its root directory and runs `init` there.

In Claude Code, [the suss plugin](/guides/supervise-an-agent) starts this server for you, and also checks each edit the agent makes.

The server reads `suss.json`, which `npx @suss/cli init` writes. The file lists which packs to read the code with and where your contracts are.

If you don't have one, the server picks the packs `init` would have picked and prints a note on stderr. When the project doesn't match any pack, every answer comes back empty, and `suss_status` explains why.

## Tools

| Tool | What it does | When an agent calls it |
|---|---|---|
| `suss_ask` | Works out the answer to one question about one boundary, from the code as it is right now. | Before it changes a route, a table or a function signature. |
| `suss_check` | Compares both sides of every boundary and reports where the two disagree. | After writing code that crosses a boundary. |
| `suss_boundaries` | Lists the boundaries, grouped by which sides are present. | To get oriented, and after `suss_check` comes back empty. |
| `suss_stub_draft` | Drafts a stub for a package suss can't read into. | When the project uses a compiled binding or a private wrapper. |
| `suss_intent_outcomes` | Lists the outcomes your boundary intent documents declare. | Before it writes or edits a PRD scenario's `link`. |
| `suss_status` | Shows which commands ran, which failed, and what the reads didn't read. | When an answer looks thinner than you would expect from the code. |
| `suss_feedback` | Drafts a problem report and returns the link to its GitHub form without posting anything. | When a finding looks wrong, suss missed a bug, a library has no pack, or a tool crashed. |

Every tool is marked read-only and doesn't change anything in your tree. The host doesn't have to ask you before it calls one.

### `suss_ask`

`suss_ask` takes one question about one boundary and works the answer out from the code as it is right now. Your agent calls this one before it changes a route, a table or a function signature.

The `question` has to be one of the forms below. An optional `limit` sets how many results come back before the rest are counted and left out.

```
what can I project from <boundary>   the statuses a route returns, the fields a store serves
what reads <boundary>                every unit that reads it, with the file, line and call
what writes <boundary>               the same, for writes
what invokes <boundary>              the same, for invocations of a function or a queue
what calls <unit or boundary>        every unit that calls it, in-process or across a route or table
what does <unit> reach               every boundary a file or a summary goes through
what reaches <target>                every boundary that ends up going through the target
what does <package or unit> provide  every boundary it provides, one per line
how is <unit or boundary> used       every call into it, grouped by what each call passes, with its callers
why does <unit> reach <boundary>     the call chain, with each hop proved from source
why does <name> at <file>:<line> resolve to <target>
```

### `suss_check`

`suss_check` compares both sides of every boundary and reports where the two disagree, such as a caller reading a field the provider never returns or a status that callers don't handle. An agent runs it after writing code that crosses a boundary.

| Argument | What it does |
|---|---|
| `boundary` | Narrows a whole-project report down to one thing. |
| `base` | Reviews a branch, given a ref such as `origin/main`. The result keeps the findings that are new since the commit the branch started from and touch what it changed, and lists the ones it resolved. It works the way [`suss check --base`](/reference/cli/check#checking-a-pull-request) does. |
| `confidence` | `"high"` leaves out the findings suss marked low confidence. |

The result lists the groups `suss check` prints: the findings one cause explains come once, with the rule that accepts all of them. `counts` has every finding by severity, and how many are low confidence.

### `suss_boundaries`

`suss_boundaries` lists the boundaries in three groups: the ones with both sides present, the ones only something serves, and the ones only something calls.

An agent uses it to get oriented in an unfamiliar project. When `suss_check` comes back empty, it shows whether the two sides agreed or suss didn't compare anything.

### `suss_stub_draft`

`suss_stub_draft` handles a `package` your project uses that suss can't read into, such as a compiled binding or a private wrapper. It drafts a stub for that package from your own call sites and leaves the semantic blanks for you or the agent to fill in from the package's source.

[Teach suss a dependency](/guides/teach-a-dependency) covers the file it writes.

### `suss_intent_outcomes`

`suss_intent_outcomes` lists the outcomes your boundary intent documents declare. Each one comes back as `<intent-name>.<outcome-id>`, the string a PRD scenario puts in its `link`. Pass an `intentDir` when the documents are somewhere other than `intent/`.

An agent calls it before it writes or edits a `link`. The intent name and the outcome id are both declared in a boundary intent document. A link made up from the feature description is a guess. A link to an undeclared outcome comes back from `suss_check` as `danglingScenarioLink`.

### `suss_status`

`suss_status` shows which extract and contract commands ran, which of them failed, and whether they came from a `suss.json` or the server picked them itself.

It also lists what the reads didn't read, one line each, the same lines `suss check` prints under "Not read". A database pack that doesn't read anything until it's told which database is behind the connection is one. A Vue component, or a folder deeper than `suss init` looks, is another. Call it when an answer looks thinner than you would expect from the code.

### `suss_feedback`

`suss_feedback` takes a `kind` (`wrong-finding`, `missed-bug`, `support-request`, `crash` or `slow`) and what the agent knows, and returns a draft and a link to the GitHub form. It doesn't post anything.

The link fills in only suss's version, the Node major version, the operating system family, the language, a finding kind and severity, and a library name suss already knows. Nothing from your code enters the link. See [Report a problem](/guides/report-a-problem).

## Example answer

An agent about to edit a route asks what it returns today:

```
suss_ask { "question": "what can I project from GET /orders/{reference}" }
```

```json
{
  "question": "what can I project from GET /orders/{reference}",
  "shape": "declares",
  "subject": "GET /orders/{reference}",
  "found": true,
  "headline": "GET /orders/{reference} declares 2 things you can ask it for:",
  "items": [
    {
      "what": "response",
      "name": "404",
      "detail": "error",
      "from": "orders-api::src/api.ts::get#GET /orders/{reference}"
    },
    {
      "what": "response",
      "name": "200",
      "from": "orders-api::src/api.ts::get#GET /orders/{reference}"
    }
  ],
  "needs": [],
  "caveats": []
}
```

| Field | What to do with it |
|---|---|
| `found` | Read it first. |
| `needs` | When `found` is false, it lists the input that would let suss answer, and that is usually what to go and fix. |
| `caveats` | It contains one `warning:` line for every call suss couldn't follow, with the file and line of the unit it was in. An agent uses those lines to tell a complete answer from one that stopped partway. |

## File watching

The server runs one extract when it starts, then watches the tree. When a source file changes, it re-runs the part of the extract that file affects. Every answer describes your working tree as it is now. Editing one file only costs one file's worth of work.

## Agent instructions

You have to tell the agent to use suss. `suss init --write` writes this section into the instruction files coding agents read (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/suss.mdc`, `.github/copilot-instructions.md`, `GEMINI.md`, `.windsurfrules`, or `.agents/plugins/suss/rules/AGENTS.md`), creating `AGENTS.md` when none exist:

```md
<!--@include: ../../packages/cli/src/agentInstructions.md-->
```

Inside `<!-- suss:start -->` and `<!-- suss:end -->` markers, `init` follows those lines with a map of what suss reads and doesn't read in this repository, plus shell `npx @suss/cli ask` commands for background agents without an MCP server. Rerunning `suss init --write` refreshes only the marked block and leaves everything outside it untouched.

The [MCP package README](https://github.com/nimbuscloud-ai/suss/tree/main/packages/mcp) covers how to mount the server on a different transport.
