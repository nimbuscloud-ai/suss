---
title: Write a pack
description: Build a pack for a framework suss doesn't ship yet, run it through the CLI, and register it so -f finds it.
---

# Write a pack

Write a pack when suss doesn't ship one for a library your code uses. The example below builds one for [itty-router](https://itty.dev/itty-router) from start to finish and runs it through the CLI. The finished pack is fifty lines of data.

Here is the code to be read:

```ts
// src/routes.ts
import { Router, error, json } from "itty-router";

import { findUser } from "./db.js";

const router = Router();

router.get("/users/:id", async ({ params }) => {
  const user = await findUser(params.id);
  if (!user) {
    return error(404, "no such user");
  }
  return json(user);
});
```

This is a pack for a framework, which finds the units your code is made of. A pack for a library those units call, such as a database client or an HTTP client, is written differently, and [Library calls](#library-calls) below covers it.

## Discovery

Start with a pack that only finds the units, and leave `terminals` empty. itty-router registers a handler with `router.get(path, handler)`, the way Express and Hono do. `@suss/extractor` ships `httpRouteDiscovery` for that. The pack passes it the module, the names it exports, and the verbs:

```js
// index.mjs
import { httpRouteDiscovery } from "@suss/extractor";

export function ittyRouter() {
  return {
    name: "itty-router",
    protocol: "http",
    languages: ["typescript", "javascript"],

    discovery: httpRouteDiscovery({
      importModule: "itty-router",
      importNames: ["Router", "AutoRouter"],
      methods: [".get", ".post", ".put", ".patch", ".delete"],
    }),

    terminals: [],
    inputMapping: { type: "objectParam", knownProperties: {} },
  };
}

export default ittyRouter;
```

`name` is what summaries record as the pack that recognized the boundary. `protocol` is the transport, here `"http"`. Export the factory as the default, since that's what the CLI loads.

Put that in a separate package with `@suss/extractor` as a dependency, install it in the project, and point `-f` at the package name:

```bash
$ suss extract --dir src -f @acme/suss-pack-itty-router -o summaries.json
Wrote 2 summaries to /projects/api/summaries.json in 0.22s

Pack health (1):
  no-output  itty-router  1 summaries -> 0 transitions
```

Discovery works. The pack finds the right units without describing what happens inside them, and the CLI reports exactly that. This is a good place to check your work.

The `no-output` line in the health report means the pack claimed a unit without describing anything inside it. `suss inspect` reports the same thing under the route it applies to:

```
routes.ts
└─ GET /users/{id}  (itty-router handler | line 7 | confidence: low)
   
       !! 2 returns in this function don't match any of the terminal shapes this pack looks for, so what they produce is not described here
```

The method and path are already right, and the confidence is low because the pack doesn't yet describe what the route returns. [The troubleshooting guide](/guides/fix-an-empty-run) covers the other health codes.

## Terminals and inputs

A framework pack has three required fields, and you fill each one in from what the framework does. Discovery covered the first, and this step covers the other two:

| Question | itty-router's answer | Field |
|---|---|---|
| How does the framework register a handler? | `router.get(path, handler)`, on a router built by the imported `Router` | `discovery`, through `httpRouteDiscovery` |
| What does producing a response look like? | returning `json(body)` or `error(status, message)`, both imported from the library | `terminals`, as `functionCall` matches |
| How do inputs arrive? | one object the handler destructures, `({ params })` | `inputMapping`, as `objectParam` with `params` mapped to the path parameters |

[Pack patterns](/packs/patterns/) has every variant of each field. `json(user)` and `error(404, "no such user")` are calls to imported functions, and neither is a method on a parameter. Both are `functionCall` matches.

Set `requiresImport` on each. `json` and `error` are ordinary names, and without the gate the pack would read a project's own `json` helper as itty-router's, get the argument order wrong, and report high confidence while doing it.

```js
terminals: [
  {
    kind: "response",
    match: {
      type: "functionCall",
      functionName: "json",
      requiresImport: ["itty-router"],
    },
    extraction: {
      body: { from: "argument", position: 0 },
      defaultStatusCode: 200,
    },
  },
  {
    kind: "response",
    match: {
      type: "functionCall",
      functionName: "error",
      requiresImport: ["itty-router"],
    },
    extraction: {
      statusCode: { from: "argument", position: 0 },
      body: { from: "argument", position: 1 },
    },
  },
],

inputMapping: {
  type: "objectParam",
  knownProperties: { params: "pathParams", query: "queryParams" },
},
```

`defaultStatusCode: 200` is the framework's own default for `json(body)`, which doesn't take a status. Without it the transition comes out without a status code and inspect renders `???`.

Run it again:

```bash
$ suss extract --dir src -f @acme/suss-pack-itty-router -o summaries.json
Wrote 2 summaries to /projects/api/summaries.json in 0.23s

$ suss inspect summaries.json
routes.ts
└─ GET /users/{id}  (itty-router handler | line 7)
       if  !findUser()
         -> 404 "no such user"
           + db.findUser →
       else
         -> 200 { id, name }
           + db.findUser →

db.ts
└─ findUser  (reachable library | line 1)
       -> return { id, name } | null

2 summaries.
```

You get both branches, both status codes, the fields of each body, and the call into `db.ts` that each branch makes. That's enough for the checker to pair this route against a client, an OpenAPI spec, or an intent doc.

## Library calls

A library your handlers call, such as a key-value store, doesn't discover any units. Its pack declares which calls count and what each one reads or writes, with a builder from `@suss/recognize`, and `pack()` turns the declarations into a `PatternPack`:

```js
// index.mjs
import { constructedFrom, pack, storageCalls } from "@suss/recognize";

const CALLS = storageCalls({
  system: "keyv",
  client: constructedFrom({ from: ["keyv"], named: ["default", "Keyv"] }),
})
  .methods({
    get: { kind: "read", selector: { at: 0 } },
    set: { kind: "write", selector: { at: 0 } },
    delete: { kind: "write", selector: { at: 0 } },
  })
  .example('keyv.get("session:42")');

export default function keyvPack() {
  return pack("keyv", [CALLS], {
    languages: ["typescript", "javascript"],
    recognizedAs: "@acme/suss-pack-keyv",
  });
}
```

`client` says where the receiver of a call has to come from, here a `new Keyv()` from the `keyv` package. A project's own object with a `get` method is left alone. The methods table says what each call does and which argument is the key.

`.example` gives one call the declaration matches, which the pack's test runs and pack health asks for. `pack()` skips a file that never imports `keyv`, or any other module the declaration starts from.

Run it beside a framework pack, `-f hono -f @acme/suss-pack-keyv`, and every handler that calls the store gets a storage effect for the key it reads or writes.

An HTTP client is declared the same way with `httpRequests`, and its pack lists the compiled chains under `requestRecognizers`. [Build a pack with `@suss/recognize`](/packs/recognize/) covers every builder, common library patterns and pack testing in full.

## Hardcoded names

Every identifier written into a pack has to be one the library itself declares. `Router`, `json` and `error` come from itty-router. They belong in the pack.

A wrapper your own team wrote doesn't. It goes in the pack's options, which the CLI fills from `-f <pack>=config.json` or from a [dependency stub](/guides/teach-a-dependency). In TypeScript, with the factory typed against the options interface, that looks like this:

```ts
export interface IttyRouterOptions {
  /** Response helpers this project composes the library's own into. */
  responseHelpers?: string[];
}

export function ittyRouter(options: IttyRouterOptions = {}): PatternPack {
  // ...
}
```

A name that one codebase chose gives every other user false matches. It also inflates any coverage number measured against that codebase, because discovery then finds those units by name instead of by pattern.

## Configuration

Some packs can't read anything until the project tells them one fact. ActiveRecord talks to Postgres, MySQL and SQLite through the same calls. Its pack has to be told which database is behind the connection. A pack declares a value like that under `configuration` on its `declares`:

```ts
configuration: {
  file: "suss.activerecord.json",
  example: { storageSystem: "postgresql" },
  required: true,
  why: "which database is behind the connection: postgresql, mysql, or sqlite.",
  readFromProject: storageSystemFromDatabaseYml,
  databaseOption: "storageSystem",
},
```

| Field | What it does |
|---|---|
| `file` | Where the values go, relative to the project. |
| `example` | A starting point, with the project's own values to fill in. |
| `required` | Whether the pack refuses to run without the values. |
| `why` | What the value is, in a sentence. |
| `defaults` | The values every project the library's own generator makes has. |
| `readFromProject` | Reads the values from a file the project already has. |
| `databaseOption` | The option that says which database is behind the connection, for a library that talks to several. |
| `paths` | The options whose value is a file or directory path. |

`suss init` writes `file` for the project when it can fill the values in, and lists the pack in `suss.json`. It fills them from three places, and a value from a higher row wins over one from a lower row:

| Source | Where the value comes from |
|---|---|
| `readFromProject` | A file the library itself reads, such as Rails' `config/database.yml`. Init calls it with the project root, and it returns the values and where it found them, as in `{ values: { storageSystem: "sqlite" }, from: "the development adapter in config/database.yml" }`. |
| The database init works out | For `databaseOption`, from what every stack declares, when `readFromProject` doesn't settle it. |
| `defaults` | Written as they are. |

Init prints where each value came from. When a required value doesn't come from any of them, init still lists the pack, and every run reports that the pack doesn't read anything until the value is set, with `example` to fill in.

### Database option

To work out `databaseOption`, init reads the database driver in the project's manifest, such as `pg` in `Gemfile.lock` or `psycopg` in `pyproject.toml`. It also reads the scheme of a `DATABASE_URL` in `.env.example` or the other environment files.

When the project declares more than one database, init takes the one `readFromProject` gave, then the `DATABASE_URL`, then the first driver, and prints a line saying which it took over which.

Write `readFromProject` only when the library says where that file lives, for the same reason a pack hardcodes only what the library defines. The function should read that file, or the copy a project checks in for it such as `database.yml.sample`, and return. It returns null when the file is missing or doesn't settle the value, such as an adapter written as ERB.

### Path options

When an option is a file or directory path, list it under `paths`, as the Rails pack does with `paths: ["root", "routesFile", "engineRoots", "routesFiles"]`. The pack also declares `configDirectory` in its options schema, and resolves a relative path against it. The CLI fills that in with the config file's folder.

When it loads the pack, the CLI checks each listed path and reports any that doesn't point at a file or directory. A config file kept outside the project then doesn't leave the pack quietly reading an empty directory. A test fails when a pack takes `configDirectory` and doesn't list any `paths`.

## Publishing and contributing

A pack works as soon as the CLI can import it. `-f @acme/suss-pack-itty-router` imports the package as written. A pack published under your own scope, or linked into `node_modules`, runs without further setup. To run it every time, list its package name under `packs` in `suss.json`, which [doesn't take a path](/reference/cli/extract#custom-packs).

A newer suss can rename a field that your published pack still has under its old name. For the fields of `wraps`, suss checks this when it loads the pack. It stops before it reads any code and lists each entry to change.

suss imports your pack only in a run that reads the pack's language, and that run loads the language's adapter as well. Importing the adapter or `ts-morph` at the top of the pack therefore adds nothing to the run. For any other large library, such as a parser that one hook uses, load it inside the hook. A hook is synchronous, so use `createRequire`:

```ts
import { createRequire } from "node:module";

const load = createRequire(import.meta.url);

function readRoutes(file: string) {
  const { parse } = load("some-parser");
  // ...
}
```

A pack in `@suss/packs` has one more rule. `suss init` and `suss check` read what every pack there declares, and a declaration with a function in it, such as `readFromProject`, is imported from its pack. That pack can't import an adapter or `ts-morph` at the top, because every `check` would then load it. `packages/cli/src/loadedModules.test.ts` fails when one does.

Contributing the pack to suss takes a few more edits. A check fails for each one you miss:

| Edit | What reads it |
|---|---|
| `packages/framework/<name>/`, with `private: true` on its manifest, a `README.md`, a `vocabulary.json` mapping each identifier the pack hardcodes to where in the library it comes from, and an exported `declares: PackDeclaration` | `npm run check:packs`, and `npm run check:vocabulary` for the vocabulary file |
| `packages/packs/src/<name>.ts`, re-exporting `default`, `declares` and `optionsSchema` from the pack, plus a `./<name>` subpath in the exports of `packages/packs/package.json` and a devDependency on the pack so turbo builds it first | `npm run check:packs` |
| `<name>: "@suss/packs/<name>"` in `BUILTIN_FRAMEWORKS` in `packages/cli/src/extract.ts`, since `-f <name>` resolves through that table | `npm run check:packs` |
| `<name>: "<language>"` in `PACK_LANGUAGE` in the same file, when the pack reads a language other than TypeScript | `packages/cli/src/extract.test.ts`, which compares it with the language `declares` gives |
| `sides` on `declares`, and a sample of code the pack reads in `packages/cli/src/__fixtures__/packSamples.ts` | `packages/cli/src/packSides.test.ts`, which runs every pack over its sample and compares the boundaries that come out with `sides` |
| An entry in `scripts/coverage-packages.mjs`, for the coverage gate and the badge in the catalog | `npm run check:coverage-packages` |
| The pack's `tsconfig.typecheck.json` in the `references` of the one at the repository's root | `npm run check:coverage-packages` |
| A mention in the [pack catalog](/packs/catalog) | `npm run check:pack-counts` |

Each entry in `sides` is one side of a boundary the pack reads, such as `{ semantics: "storage", role: "consumer", system: "redis" }` in the Redis pack. On a message bus the provider sends and the consumer receives. Leave `system` out when an option picks the store. When a pack leaves `sides` out, suss assumes it reads every side of its kind.

A pack can be added before the CLI runs its language. Leave out its sample, and its mentions in the README and the catalog. Until the CLI runs the language, `-f <name>` stops with a message saying suss doesn't read it yet, and the checks above don't ask for any of the three.

`npm run docs:packs` writes the catalog's tables from `declares`.

## Testing

A pack test has two layers.

The first layer checks the pattern object, to confirm the returned `PatternPack` is put together the way you meant. Assert on `pack.discovery[i].match.type`, `pack.terminals[i].match` and `inputMapping.knownProperties`. These catch a refactor that silently drops a verb.

The second layer tests extraction end to end. Build a ts-morph project over a fixture, run the adapter, and assert on the summaries:

```ts
const adapter = createTypeScriptAdapter({
  frameworks: [ittyRouter()],
  cacheDir: null,
});
adapter.tsProject.addSourceFileAtPath(FIXTURE);
const summaries = await adapter.extractAll();
```

Assert on status codes, transition counts, input roles, and gaps if the pack reads a declared contract. Share the summaries through `beforeAll` so the ts-morph setup runs once per file.

Where the setup is heavy the shipped tests raise the timeout to 30 seconds, since pack tests run concurrently under turbo. `packages/framework/hono/src/index.test.ts` is a short example of both layers.

A pack built from declarations has one more test. `runExamples(pack, run)` from `@suss/recognize` hands each declaration's example to `run`, a function you write that compiles one line and returns the effects the pack recorded. The test asserts the effect each example states. When the library changes and an example stops matching, the test fails.

Inside the repository, the pack harness in `tools/pack-harness` writes the library's types into a test project and builds `run` for you, and `packages/framework/redis/src/index.test.ts` uses it.

## Engine internals

A pack author doesn't touch the engine. You can write a pack without learning how conditions are extracted, how the extractor assembles a summary, or what any other pack does.

If the patterns don't cover your framework, or you find yourself reaching past your pack's own directory into the engine to express a pattern, the pattern system is missing something. Open an issue for it instead of working around it in the pack. A pattern that only one pack can express points at a gap in the pattern system.
