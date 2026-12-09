---
title: Build a pack
description: Write a @suss/recognize pack for a key-value store client from scratch, run it against a Hono API, and read what suss inspect prints.
---

# Build a pack

A pack written with `@suss/recognize` describes a library as plain data. You state where a client comes from, which methods count, and which arguments name the target. `@suss/recognize` compiles that data into the hooks that the TypeScript, Python and Ruby adapters call during extraction.

## The library and the app

Suppose your team uses a small TypeScript key-value client called `stash-kv`. Its type declarations export one class:

```ts
// node_modules/stash-kv/index.d.ts
export class StashClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  hget(key: string, field: string): Promise<string | null>;
  hset(key: string, field: string, value: string): Promise<void>;
  del(...keys: string[]): Promise<number>;
}
```

A Hono service in `src/tickets.ts` uses `stash-kv` to read and update ticket status:

```ts
// src/tickets.ts
import { Hono } from "hono";
import { StashClient } from "stash-kv";

const app = new Hono();
const stash = new StashClient();

app.get("/tickets/:id", async (c) => {
  const id = c.req.param("id");
  const status = await stash.hget(`ticket:${id}`, "status");
  if (!status) {
    return c.json({ error: "not found" }, 404);
  }
  return c.json({ id, status });
});

app.post("/tickets/:id/close", async (c) => {
  const id = c.req.param("id");
  await stash.hset(`ticket:${id}`, "status", "closed");
  return c.json({ id, status: "closed" });
});
```

Running `suss extract --dir src -f hono` finds both routes, and records `stash.hget` and `stash.hset` as plain function calls. Without a pack for `stash-kv`, suss can't tell that those calls read and write a shared store.

## Create the pack package

Create a small package named `@acme/suss-pack-stash` with `@suss/recognize` as a dependency:

```json
{
  "name": "@acme/suss-pack-stash",
  "version": "0.1.0",
  "type": "module",
  "main": "./index.mjs",
  "dependencies": {
    "@suss/recognize": "^0.41.0"
  }
}
```

Every call pack follows the same four steps in `index.mjs`:

1. Pick a builder for the kind of call, here `storageCalls`.
2. Tell it where a match starts (`declaredBy("stash-kv")`).
3. List each method and where its key and field arguments are.
4. Assemble the declarations with `pack()`.

```js
// index.mjs
import { declaredBy, pack, storageCalls } from "@suss/recognize";

const COMMANDS = {
  get: { kind: "read", selector: { at: 0 } },
  set: { kind: "write", selector: { at: 0 } },
  hget: { kind: "read", selector: { at: 0 }, fields: { at: 1 } },
  hset: { kind: "write", selector: { at: 0 }, fields: { at: 1 } },
  del: { kind: "write", selector: { from: 0 } },
};

function bucketOf(keys) {
  const buckets = new Set(keys.map((key) => key.split(":")[0] ?? key));
  if (buckets.size !== 1) {
    return null;
  }
  const [only] = [...buckets];
  return only === undefined || only.includes("{") ? null : only;
}

const CALLS = storageCalls({
  system: "stash",
  client: declaredBy("stash-kv"),
})
  .methods(COMMANDS)
  .container(bucketOf)
  .example('stash.get("ticket:42")');

export default function stashPack() {
  return pack("stash", [CALLS], {
    languages: ["typescript", "javascript"],
    recognizedAs: "@acme/suss-pack-stash",
  });
}
```

Here is what each part does:

- `system: "stash"` names the store in the effects the pack records. Both readers and writers have to use the same system name to pair.
- `client: declaredBy("stash-kv")` starts a match only when the method's type declaration comes from `stash-kv`. A project's own helper with a `get` or `del` method won't match.
- `.methods(COMMANDS)` maps each method name to whether it reads or writes, which argument gives the key (`selector`), and which argument gives the hash field (`fields`). `{ at: 0 }` reads the first argument. `{ from: 0 }` reads every argument from position 0 onward for variadic methods like `del(...keys)`.
- `.container(bucketOf)` splits a key like `ticket:{id}` at the first colon and returns `"ticket"`. Every call against `ticket:*` lands on the same `stash:ticket` container. If a call passes keys from two prefixes, or a prefix built at runtime (`{prefix}:42`), `bucketOf` returns `null` rather than guessing.
- `.example('stash.get("ticket:42")')` attaches one call the declaration matches. You can run it in your test suite with `runExamples`, and pack health flags a declaration that omits it.
- `pack("stash", [CALLS], ...)` returns a `PatternPack`. It derives `protocol: "stash"` from the builder and sets `requiresImport: ["stash-kv"]` from `declaredBy`, skipping files that don't reach `stash-kv`.

Export the factory as the default export because that's what the CLI imports.

## Run the pack

Install `@acme/suss-pack-stash` into the service (or link it into `node_modules`) and pass it to `suss extract` beside `hono`:

<!-- suss:unchecked the pack is a user-authored npm package outside this repository, so check:examples cannot resolve @acme/suss-pack-stash in a temporary directory -->

```bash
suss extract --dir src -f hono -f @acme/suss-pack-stash -o summaries.json
suss inspect summaries.json
```

```
tickets.ts
├─ GET /tickets/{id}  (hono handler | line 8)
│      if  !stash.hget()
│        -> 404 { error }
│          + c.req.param
│          + stash.hget
│          + reads stash:ticket
│      else
│        -> 200 { id, status }
│          + c.req.param
│          + stash.hget
│          + reads stash:ticket
│
└─ POST /tickets/{id}/close  (hono handler | line 17)
       -> 200 { id, status }
         + c.req.param
         + stash.hset
         + writes stash:ticket

2 summaries.
```

## Read the output

Each route handler now has storage effects next to its call list:

- `GET /tickets/{id}` has `+ reads stash:ticket` on both branches. The template literal `` `ticket:${id}` `` resolved to `ticket:{id}`, `bucketOf` extracted `ticket`, and `hget` marked the operation as a read with field `"status"`.
- `POST /tickets/{id}/close` has `+ writes stash:ticket`, because `hset` is a write on the same container.
- Because both routes use `stash:ticket`, `suss ask "what reads stash:ticket"` and `suss check` now see the shared boundary between the reader and the writer.

## Next steps

Pick the builder that matches the library you're wrapping:

- [Storage and SQL](/packs/recognize/storage-and-sql) for stores, ORMs and raw SQL clients
- [HTTP requests](/packs/recognize/http-requests) for HTTP client libraries
- [Messages](/packs/recognize/messages) for queue producers and consumers
- [Function invocations](/packs/recognize/unit-invokes) for calls that invoke deployed functions
- [Callbacks and rendered props](/packs/recognize/callbacks-and-props) for hooks, timers and UI event handlers
- [Environment, schema and streams](/packs/recognize/environment-and-streams) for environment reads, schema parsers and stdout/stderr writes
- [Command objects and query chains](/packs/recognize/command-and-query-chains) for SDK command classes and chained query builders
- [Route tables and test cases](/packs/recognize/route-tables-and-tests) for separate route files and test runners
- [Test your pack](/packs/recognize/testing) for `.example()` checks and `@suss/pack-harness`
