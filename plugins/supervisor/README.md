# suss for Claude Code

After each edit Claude makes, this plugin has [suss](https://suss.sh) read the project again and compare both sides of every boundary the edit touched: a route and the clients that call it, a table and the code that reads and writes it, a queue and the code on each end. When an edit breaks the other side, Claude hears about it right away, with the file and line on both sides, and fixes it before you read the diff. When Claude stops, you get a short report of what the turn changed about each route, table and queue.

Before its first edit for a request, Claude writes down the behavior changes it intends. At the stop, suss checks the work against that list and says what was done, what was not, and what changed that nobody asked for.

The plugin also starts the suss MCP server, so Claude can ask what reads a table or what calls a route before it changes one, and it adds a skill that tells Claude when to ask. suss reads TypeScript, Python and Ruby on your machine, without using AI.

## Install

```bash
claude plugin marketplace add nimbuscloud-ai/suss --sparse .claude-plugin plugins && claude plugin install suss@suss
```

Then run `npx @suss/cli init` once in the project, so suss knows which frameworks and specs to read. Without a `suss.json` the plugin reads what `init` would pick, and when nothing in the project matches, it says so once and stays out of the way.

## Where it works

It is built for Claude Code, where the checks after each edit, the stop report, the MCP server and the skills all load. Cowork loads the hooks and the MCP server when the session runs on your computer. Chat on claude.ai loads only the skills, which need a shell in the repository, so the plugin does little there.

## What it runs, writes and sends

- **What it runs.** The hooks run `suss`, and the MCP server runs `@suss/mcp`. Each is the project's own copy when somebody installed it and it is this plugin's release or newer. Otherwise `npx` downloads the plugin's release from npm once and caches it. A copy that is checked into git doesn't run, and the plugin tells you once in a session when it leaves one out.
- **What it sends.** Nothing about your code leaves your machine, and the plugin has no telemetry. Its only network traffic is that first download, from registry.npmjs.org or the registry in your own `~/.npmrc`, and a fetch of any spec your `suss.json` gives as a URL.
- **What it writes.** Everything goes under `.suss/` in the project: suss's per-file cache, and a record of each session with the messages you sent, the change list, the summaries suss read and the reports. suss keeps your messages so the stop check can compare the change list with what you asked for. When the session ends, the plugin deletes the summaries and keeps the rest.
- **When it runs.** At session start it reads the whole project, waiting up to 90 seconds. After each Edit or Write it reads what changed, waiting up to 5 seconds before passing the result on at the next hook. At each stop it waits up to 60 seconds.

## Learn more

- [Check an agent's edits](https://suss.sh/guides/supervise-an-agent) shows each hook, the stop report and the change list.
- [Use suss with your coding agent](https://suss.sh/start/use-with-your-agent) lists the MCP server's tools and how to read an answer.
- Report a problem at [github.com/nimbuscloud-ai/suss/issues](https://github.com/nimbuscloud-ai/suss/issues).
- [DESIGN.md](DESIGN.md) explains how the hooks and the background worker share the work, for anyone changing the plugin.

Licensed under Apache 2.0.
