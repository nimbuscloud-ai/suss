# @suss/mcp

Part of [suss](https://github.com/nimbuscloud-ai/suss), which reads both sides of every call in a repository and says where the two disagree.

An MCP server over suss. A coding agent can ask what a route serves,
what reads a table, and where two sides of a boundary disagree, at the
moment it needs to know.

The server keeps its summaries current while it runs, so an answer
describes the working tree as it is now. It does not depend on when
somebody last ran an extract.

## Run it

```bash
npx @suss/mcp /path/to/project
```

With no path it reads the working directory. Keep the path argument in a
global MCP config if your host can start in `$HOME`. Without `suss.json`,
the server picks the packs `suss init` would pick and notes that on stderr.

In a host that reads a config file:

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

## The tools

| Tool | What to use it for |
|---|---|
| `suss_ask` | One question about one boundary. The question forms are in the tool description. |
| `suss_check` | Compare both sides of every boundary and report where they disagree. Takes a boundary to narrow to, or a git `base` such as `origin/main` to keep the findings the change since that branch introduced, and `confidence: "high"` to leave out the findings suss marked low confidence. |
| `suss_boundaries` | The boundaries, split into the ones with both sides and the ones with only one. |
| `suss_stub_draft` | A draft stub for a package suss cannot read into, built from how this project calls it. |
| `suss_intent_outcomes` | Every outcome the boundary intent documents declare, as the `link` a PRD scenario writes. |
| `suss_status` | Which commands ran, which failed, whether the project has a `suss.json`, and what the reads didn't read, one line each, the same lines `suss check` prints under "Not read". |
| `suss_feedback` | A draft report about suss for the user to file, and the link to its GitHub form: a wrong finding, a missed bug, a library suss has no pack for, a crash, or a run that takes too long. It posts nothing, and the link doesn't carry anything from the code. A server that stops with an error prints the crash report link on stderr instead. |

Every tool is read-only, so a host doesn't need to prompt before calling one.

Each answer is trimmed to leave the model room to act on it. `suss_check`
lists the first twenty groups `suss check` prints, puts full totals in
`counts` and `findingCounts`, and lists colliding providers under `collisions`.
`suss_boundaries` trims its three lists the same way and keeps totals in `counts`.

Reach for `suss_ask` first. Ask about a table before changing it, and
ask what calls a function before changing its signature. When it cannot
answer, `needs` lists the input that would let it, and that is usually
the thing to act on.

The cache and the socket record go under `.suss` in the project. Pass
`--cache-dir <path>` after the project, or set `SUSS_CACHE_DIR`, to put
them elsewhere, for a checkout you cannot write to.

## Staying current

The server connects to its host first and reads `suss.json` in the
background, so a host with a short connect timeout never waits on a
cold extract. A tool call that arrives before that first build finishes
waits for the build instead of answering from nothing. `suss_status`
does not wait, and reports that a build is in progress.

Once the first build finishes, the server keeps the summaries in its
own directory and watches the tree. When a source file changes, it waits
until writes have stopped for 400ms, then re-runs the extract and
contract commands listed in `suss.json`.

A build can read files outside the project folder, such as those of the
next package in a monorepo. The server watches their folders, and looks
once a second at each tsconfig there and the `package.json` beside it.

The server keeps each command's adapter between builds. A TypeScript
build after an edit parses only the files whose text changed and keeps
the compiler's program, and a Python or Ruby build keeps every
unchanged file's tree. The disk cache that `suss extract` keeps per
file then decides which summaries to rebuild. A Go or Rust build after
an edit reads the whole project again. After a build served whole from the
cache, the server loads the program anyway, so the first edit is fast.

A large TypeScript program takes gigabytes: the server raises its own
heap the way the CLI does, and lets the programs go after 30 minutes
with no build. With 4 GB of memory or less, in the machine or the
container, it lets them go after every build. The next build costs what a
CLI run with a warm cache costs.

## The plugin's socket

The supervisor plugin's hooks run `extract --out-dir` and
`check --since --json` after every edit. The first server started for
a repository listens on a local socket and writes its path to
`.suss/live/server.json`, and the hooks send those commands there and
get back what the CLI would have printed. When the same user starts
another server for the repository, the first one builds for it. The
hooks run the CLI when no server is up or serves the command, and when
the server can't write that file, which it says when it starts.

Writes under `node_modules`, `dist`, `.git`, `coverage`, `.next`,
`.turbo`, `build`, and `.suss` are ignored. A watcher that rebuilt on
those would never stop rebuilding, since a build writes its own cache
under `.suss`.

## Mounting it yourself

`createServer` builds the server without connecting it, so a host can
put it on its own transport:

```ts
import { createServer } from "@suss/mcp";

const { server, project } = createServer({ root: "/path/to/project" });
await server.connect(myTransport);
```

`createServer` does not wait on the first build, so you can connect
right away. Await `project.settled()` first if a caller needs the build
finished before doing anything else.

Pass `watch: false` to extract once and stop there. Pass `summaryDir` to
put the summaries in a directory you choose instead of a temporary one.
`close()` leaves that directory alone, because the server only removes
a directory it created. Pass `live: true` to listen on the plugin's
socket, which the `suss-mcp` executable does.
