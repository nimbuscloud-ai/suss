# @suss/cli

Read a codebase and check what it does at every boundary, such as a route or a table, against the clients, specs and infrastructure on the other side. It works on TypeScript, Python, Ruby, Go and Rust.

This package is the command line for [suss](https://github.com/nimbuscloud-ai/suss). It gives the same output every time for the same code, and it doesn't use a model.

## Check a project

Run one command at the root of a repository:

```bash
npx @suss/cli check
```

suss picks the packs your project uses from its dependencies, reads each service and schema, pairs both sides of every boundary, and prints where they disagree. Run `npx @suss/cli map` to write the whole project as one local HTML page you can open in a browser.

## Read one service

```bash
npx @suss/cli inspect
```

```
src/api.ts
├─ GET /users/{id}  (hono handler | line 5)
│      if  !findUser()
│        -> 404 { error }
│      elif  findUser().deletedAt
│        -> 410 { error }
│      else
│        -> 200 { id, name, email }
│
└─ POST /users  (hono handler | line 19)
       if  !c.req.json().name
         -> 400 "name is required"
       else
         -> 201 { id, name }
```

The output lists every path each handler can take, with the status and the body fields it produces. When suss couldn't follow a call, it reports that under the handler and keeps the path in the list.

## Install

```bash
npm install --save-dev @suss/cli
```

Every pack ships inside the CLI, so you don't need separate packages for `-f hono` or `-f rails`. `suss init` reads your dependencies and writes `suss.json` for your project.

## Main commands

| Command | What it does |
|---|---|
| `suss check` | Compares every provider against every consumer and reports where the two disagree |
| `suss ask` | Answers one question about one boundary, such as what writes a table or calls a route |
| `suss map` | Writes the routes, tables, env vars and findings as one local HTML page |
| `suss inspect` | Renders summaries, including `--diff` between two runs and `--flow` hop by hop |
| `suss init` | Reads your dependencies and writes `suss.json` with the packs it picked |
| `suss extract` | Reads code into summaries, one pack per framework, client or ORM |
| `suss contract` | Reads a declared artifact, such as an OpenAPI document or a SAM template, into summaries |

The [CLI reference](https://suss.sh/reference/cli/) covers every command and flag.

## In a coding agent

Your agent reaches the same summaries over MCP, so it can ask what a route reaches or what writes a table before it edits either:

```json
{
  "mcpServers": {
    "suss": { "command": "npx", "args": ["-y", "@suss/mcp", "/path/to/project"] }
  }
}
```

The package ships its own `AGENTS.md`, at `node_modules/@suss/cli/AGENTS.md`, so an agent working from an installed copy has the same guide the repository shows.

## More

- [Documentation](https://suss.sh/)
- [Add suss to a project](https://suss.sh/guides/add-to-project)
- [Every pack suss ships](https://suss.sh/packs/catalog)
- [What init reads before it suggests anything](./DESIGN.md)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../.github/badges/coverage-cli.svg)

Apache 2.0. See [LICENSE](../../LICENSE).
