---
title: suss inspect
description: Print what summaries say as text, diff two of them to see what a change did, and follow a request hop by hop with --flow.
---

# `suss inspect`

`suss inspect` renders a summary file as text you can read. Run it to see what suss made of your code, to compare two extractions and see what a change did, or to follow one request through your routing hop by hop.

```
$ suss inspect summaries/api.json
fixtures/express/handlers.ts
├─ GET /users/{id}  (express handler | line 17)
│      if  !req.params.id
│        -> 400 { error }
│      elif  !db.findById()
│        -> 404 { error }
│          + db.findById
│      elif  db.findById().role === "admin"
│        -> 200 { id, name, role, admin }
│          + db.findById
│      else
│        -> 200 { id, name, role }
│          + db.findById
│
│    Could not follow:
│      The call to db.findById lands on a declaration without a body. What runs there is missing from this summary
│
├─ GET /old-profile  (express handler | line 42)
│      -> 302
│
├─ GET /moved  (express handler | line 47)
│      -> 301
│
└─ * /webhooks/{source}  (express handler | line 55)
       -> 202 { accepted }
         + Promise.all

4 summaries.
```

Each route lists its outcomes under the tests that lead to them, and the `+` lines under an outcome are the calls it makes on the way. [Reading the output](#reading-the-output) goes through every part.

## Usage

| You want | Run |
|---|---|
| What suss reads in the project here | `suss inspect` |
| One summary file as text | `suss inspect <summaries.json>` |
| One route, file, function or table | `suss inspect --at "<target>"` |
| How the summaries in a folder pair up | `suss inspect --dir <directory>` |
| What moved between two runs | `suss inspect --diff <before> <after>` |
| Who serves one request | `suss inspect --flow "<METHOD> <url>" --dir <directory>` |

::: details Every form, with the flags each one takes

```
# The project in the working directory, read first
suss inspect [--types]

# One summary file
suss inspect <summaries.json> [--types]

# How the summaries in a folder pair up
suss inspect --dir <directory> [--types]

# One route, file, function or boundary instead of everything
suss inspect --at "<target>" [<summaries.json> | --dir <directory>] [--types]

# What moved between two summary files, or two folders of them
suss inspect --diff <before> <after> [--json] [--changed-files <path>]
             [--budget <n>] [--chain <n|full>]

# Who serves one request, hop by hop
suss inspect --flow "<METHOD> <url>" [<summaries.json> | --dir <directory>]
             [--entry <name>] [--scope <document>] [--json]
```

:::

Run without arguments, `inspect` reads the project it is run in: every entry in `suss.json`, or what `init` would pick when there is no file. It reads them into a temporary folder, then renders each file it produced. It prints the commands it ran to stderr.

## Flags

| Flag | What it does | Default |
|---|---|---|
| `--dir <path>` | Report how the summaries in a folder pair up, boundary by boundary, and which ones didn't find anything to pair with. It doesn't render the summaries themselves, except the ones `--at` picks. | none |
| `--at <target>` | Print only the summaries the target points at. The target is spelled as in [`check --at`](/reference/cli/check#reporting-on-one-thing): a route (`POST /orders`), a file (`src/dao.ts`), a file and a line (`src/dao.ts:43`), a function, a table or a queue, or a summary id. It works with a summary file, with `--dir`, and without either. When the target doesn't match anything, it prints what it couldn't find and exits `1`. It doesn't go with `--diff` or `--flow`. See [One route](#one-route). | none |
| `--diff <before> <after>` | Compare two summary files and report what moved. Given two folders, such as two that `suss extract --out-dir` wrote, it pairs their files by name and compares all of them together. See [Reading a diff](#reading-a-diff). | none |
| `--types` | Spell out the named types a summary references instead of printing their names. Applies to one file, to `--dir`, to `--at` and to a bare `inspect`; a `--diff` run ignores it. | off |
| `--json` | With `--diff` or `--flow`, write the answer as JSON. Every other form refuses it, because the file it reads is already JSON. | off |
| `--changed-files <path>` | With `--diff`, a file listing the paths a change touched, one per line, the format `git diff --name-only` writes. Those files come last in the report and are marked, since the reader has their diff already. | none |
| `--budget <n>` | With `--diff`, how many characters the report may come to. Each block is written whole or left out, and what was left out is counted on the last line. | no limit |
| `--chain <n\|full>` | With `--diff`, how many calls to print between a boundary and something it reaches. A longer chain prints its first and last call and counts the rest, as `through loadOrder -> (2 intermediate units collapsed) -> readRow`. `full` prints every call, and `0` doesn't print any. | `3` |
| `--flow "<METHOD> <url>"` | Work out who serves one request. See [`suss inspect --flow`](#suss-inspect-flow). | none |
| `--entry <name>` | With `--flow`, which node the request comes in by, when the summaries contain more than one. | the only way in |
| `--scope <document>` | With `--flow`, which document's node, when two documents declare that name. | none |
| `--cache-dir <path>` | Where the extraction cache goes when `inspect` reads the project itself. See [Cache and files](/reference/cli/#where-suss-writes). | `.suss/cache` under the project, or `SUSS_CACHE_DIR` |

## Reading the output

Summaries group by source file. Within each group they render in source order. Elbow and pipe decoration shows at a glance which summaries came out of the same file.

Read the output in this order: the file path, the header line for each summary, the branch tree, the effect lines under each output, and the `→` markers pointing at other summaries.

### Header line

```
├─ <name>  (<recognition> <kind> | line N [| <metadata>])
```

| Field | What it means |
|---|---|
| `<name>` | `METHOD /path` for a REST endpoint, `<package>::<exportPath>` for a package export, the bare function name otherwise. A generic or colliding name is path-qualified (`app/routes/_app.tsx.loader`). |
| `<recognition>` | Which pack produced this summary: `react`, `react-router`, `ts-rest`, `reachable`, and so on. |
| `<kind>` | The behavioral role: `handler`, `loader`, `action`, `component`, `library`, `caller`, `client`, `useEffect`. See [IR types](/reference/ir). |
| `line N` | The source line the function starts on. |
| `<metadata>` | Kind-specific, and optional. `useEffect` shows its dependency array (`[user, prefs]`, `(mount)`, `(every render)`). `confidence: medium` appears when confidence isn't high. |

### Branch tree

Each branch reads like an `if` in source:

```
    if  <predicate>
      -> <output>
    elif  <predicate>
      -> <output>
    else
      -> <output>
```

`if`, `elif` and `else` mirror the source, and a nested branch indents further.

Predicates render as JavaScript-like expressions (`!params.id`, `db.findById().status === 200`). A prefix shared across siblings is collapsed. That leaves each branch showing only the predicate that decides it.

Outputs come after `-> `:

| Output | What it is |
|---|---|
| `-> 200 { id, name, email }` | A REST response: the status, then the body shape. `{ ... }` records show their keys, `[...]` are arrays, primitives print as `string` / `int` / `bool` / `null`, and a union joins with `\|`. |
| `-> return <shape>` | A function return, or `-> return` alone when it doesn't return anything. |
| `-> throw <ExceptionType>` | A throw, with the constructor name when suss knows it. |
| `-> render` | React component output, followed by an indented JSX-style subtree. A self-closing leaf (`<X />`) collapses inline; an element with children expands to open and close tags. |
| `-> delegate -> <target>`, `-> emit "<event>"`, `-> void` | The other kinds of output. |

An `elif` line without an output under it means the decision tree walked past that predicate and the leaf turned up deeper inside a nested `if`. The branch in your source does have something in it.

### Effect lines

Under each output, a line starting with `+ ` records what that branch also does on the way, such as a call or a state change.

```
        -> return { files }
          + logger.info
          + getFiles →
          + + app/util/vcs.fetchFromVcs →
```

| Line | What it means |
|---|---|
| `+ <callee>` | A plain call. Without a marker, the callee isn't a separate summary to navigate to. |
| `+ <callee> →` | A follow reference: the callee resolves to another summary in the same file. |
| `+ <path/file>.<callee> →` | A cross-file follow reference, the path shown without its extension. |
| `+ <callee>, which may run <name> or <name>` | A call that picks its function at run time, such as one out of a table. One of the functions listed runs. After three, the line counts the rest. |
| `+ <callee>, which may run <name> or <name> (one of N types)` | A method called on a value that may be any of N types, such as a Go interface. The method that runs is the one its type has. |
| `+ <callee> → (runs in the background)` | A call that starts work beside this unit, as `go refresh()` does. The unit may respond before that work is done. |
| `+ <Parent>.effect#N →` | A sub-unit reference. A React component with `useEffect(...)` calls splits into the component's own summary and one per effect body, and the parent's effect line points at `effect#0`, `effect#1` and so on. |

A summary longer than about 50 body lines re-emits a compact `↳ <file> (cont.)` marker every 50 lines.

### `!!` annotations

| What you see | What it means |
|---|---|
| A top-level `!! <description>` | A gap: the declared contract says a status exists but the code doesn't have a branch that produces it, or a branch produces a status the contract doesn't declare. |
| A trailing `!! undeclared` on an output | That output's status code isn't in the declared contract for this endpoint. |

### Middleware and filters

When middleware, a filter or a dependency runs in front of a route, each one's outcomes print under a `from <wrapper>, before the handler` line, with the tests that wrapper makes.

The route's own outcomes follow under `from the handler`, and an error handler's come last, under `from <wrapper>, on a throw`. Each block tests only what its own code reads. A filter's redirect never prints under a test the route makes.

```
└─ GET /notes/{id}  (rails handler | line 8 | wrapped by require_account (app/controllers/notes_controller.rb), require_editor (app/controllers/notes_controller.rb))
       from require_account, before the handler
         if  !(@account)
           -> 401
       from require_editor, before the handler
         if  !(@account.can_edit?)
           -> 403
       from the handler
         if  note
           -> 200
         else
           -> 404
```

Middleware with more than three outcomes gets one line under each route, with its statuses and where to read the paths to them:

```
       from requireSession, before the handler: 302, 400, 401 or 500 (6 paths, listed at src/session.ts:28)
```

| The line ends with | Where the paths are |
|---|---|
| `listed at <file>:<line>` | Under the middleware's own summary, further up or down in the same output. |
| `see suss inspect --at <file>:<line>` | In the middleware's own summary, which `--at` left out of this output. |
| `listed under <route>` | Under the first route the middleware runs in front of. suss doesn't have a summary of the middleware with all of these outcomes. |

`!! 406 undeclared` at the end lists the statuses that aren't in the declared contract for the endpoint.

## One route

`--at` prints only what one target points at, instead of every summary:

```
$ suss inspect --at "GET /users/{id}" summaries/api.json
fixtures/express/handlers.ts
└─ GET /users/{id}  (express handler | line 17)
       if  !req.params.id
         -> 400 { error }
       ...

1 summary.
```

| Target | What prints |
|---|---|
| A route | The handler that serves it, with the middleware, filters and dependencies that run in front of it, as the full render prints that handler. Only the place where a long middleware's paths are listed can differ. Anything else at the same boundary prints too, such as a client that calls the route. |
| A file, or a file and a line | The units in it. |
| A table or a queue | The units that read or write it. |

The tree characters at the start of each line can differ from the full render. They depend on which other summaries print beside the block.

A bare `inspect` on a large project prints thousands of lines. When it prints more than 300, it ends with a line like this one:

```
That is 1204 summaries. To see one, run suss inspect --at <route, file, file:line, function or table>, for example --at "GET /items".
```

## Reading a diff

`--diff` reports what the code now does differently. Add a comment to a file and the transitions come out at new offsets, but the diff doesn't print anything, because the line a handler starts on has nothing to do with how it behaves.

```
$ suss inspect --diff before.json after.json
1 boundary changed: 3 outcomes.

~ serves GET /report  src/server.ts::get  (3 outcomes)
  outcomes
    + responds 404 { error }  when  !readReport()
    + responds 200 { report }  otherwise
    - responds 200 { report }  otherwise

Changes by file

src/server.ts
  ~ get
```

The first line counts what moved. Then comes a block per boundary, with up to two groups under it:

- `outcomes`, for what the boundary returns and under what test,
- `effects`, for what a request now reaches, or stopped reaching, through the calls it makes.

`otherwise` marks the path taken when the tests above it didn't match. The files whose units moved come last.

### Changed bodies

A path whose body moved under the same status and the same test prints as one line with a marker on each field: `{ id, ~total: string -> number, +currency: string, -email }`.

When the change is inside a field, the marker goes on the field inside it, written with its whole path: `{ ~meta.metric: any -> string, payload }`. A field in the records of a list prints as `~data[].metric`. After three changes inside one field, the line counts the rest, as in `and 2 more in meta`.

A path whose line reads the same before and after, because what moved is deep inside it, prints the line once. Under it goes where the path differs, with the old and new values there:

```
~ render <article />  otherwise
  output.root.children[1].children[0].sourceText: "data?.listing?.shortDesc" -> "data?.listing?.shortDescription"
```

A key that went away while another came with the same value prints as `renamed to`, and a value too long for the line prints as what kind of value it is. Anything else prints as a `~ was` line and a `now` line.

### Impossible paths

A path whose test the change made impossible gets `can no longer happen` under its line, with the values that make it impossible. Here a helper that used to return `null` when it didn't find anything returns `{}` instead, and an object is always truthy:

```
~ serves GET /orders/{id}  src/orders.ts::get  (2 outcomes)
  outcomes
    ~ was  responds 404 { error }  when  !fetchOrder()
      now  responds 404 { error }  when  !loadOrder()
           can no longer happen: loadOrder() is always an object, which is truthy
    ~ was  responds 200 Order (src/orders.ts)  when  fetchOrder()
      now  responds 200 Order (src/orders.ts)  when  loadOrder()
```

| The line says | When |
|---|---|
| `can no longer happen` | The change made the path's test impossible. |
| `can happen again` | The change made the path possible again. |
| `can never happen` | A new path can never run, or a changed path couldn't run before the change either. |

In the JSON, the outcome has `cannotHappen` with the same reason, or `canHappenAgain: true`. [Unreachable branches](/reference/summary-format#a-branch-that-can-never-run) says when suss decides a test is impossible.

### Wrapper outcomes

When several boundaries got the same outcome from one wrapper, the report prints it once under a `From <wrapper>` heading. The heading says how many of the boundaries that wrapper runs on have that outcome, and which ones are missing it.

### A deployable's environment

A deployable's environment gets a separate block when its template and its code are compared together, as they are across two folders.

It lists each variable the template started or stopped declaring, and each variable the code the deployable runs started or stopped reading. That includes code that runs once at startup, which a request doesn't reach through a call:

```
~ serves runtime-config:GetAccountFunction  cloudformation:template.yaml::GetAccountFunction  (2 effects)
  effects
    + declares ACCOUNTS_REGION from AccountsRegion
    + reads runtime-config:GetAccountFunction ACCOUNTS_REGION  through getAccountService
```

`from` gives the template parameter or resource the value comes from, when the template sets it with a reference. A read in code doesn't state a deployable. Under a route or a file, it prints as `reads runtime-config ACCOUNTS_REGION`.

### Module lines

When the project lists its modules in [`suss.json`](/reference/cli/extract#modules-of-one-application), the report adds a `Module lines` block for two kinds of change:

```
Module lines

  catalog now writes postgresql:invoices. Before this change only billing did.
  catalog now calls billing's saveInvoice (src/billing/invoiceStore.ts) from priceFor, and billing does not export it.
```

| Line | When it prints |
|---|---|
| A store whose writing modules changed | A module writes a store when any of its code writes it, directly or through the calls it makes. A module that starts calling another module's function that writes a table starts writing that table too. |
| A call across a module line | A call written in one module's code lands on a function of another module that isn't one of its public exports. A test's calls are left out. |

Neither is a finding, and neither changes the exit code.

## The diff as JSON

`--diff --json` writes `{ version, changed, summaries, boundaries, causes }`.

| Key | What it has |
|---|---|
| `summaries` | An entry for each summary that moved, marked `added`, `removed` or `changed`. A changed one has its added, removed and changed transitions written out in full. |
| `boundaries` | One entry for each boundary block, `{ change, does, boundary, unit, file, outcomes, effects }`. |
| `causes` | One entry per line printed under a `From <wrapper>` heading. |
| `modules` | There only when a module line moved. |

`boundaries` and `causes` contain what the printed report lists. The text and the JSON come from the same comparison of the two files. They list the same boundaries and put the same lines under a wrapper.

```json
{
  "change": "changed",
  "does": "serves",
  "boundary": "GET /orders/{id}",
  "unit": "show",
  "file": "src/routes.ts",
  "outcomes": [{ "change": "added", "outcome": "responds 404  when  !order" }],
  "effects": [
    {
      "change": "added",
      "effect": "writes postgresql:audit_log",
      "relation": "writes",
      "boundary": "postgresql:audit_log",
      "through": ["recordAudit"]
    }
  ]
}
```

### Outcomes and effects

Each outcome is `{ change, outcome }`. When the text prints a changed outcome as a `was` line and a `now` line, the entry also has `was`.

When the line reads the same before and after, the entry has `fields` in its place: the lines the text prints under it, each a path with its old and new values. An outcome that came from a wrapper also has `from`, the wrapper's `{ file, name }`.

Each effect is `{ change, effect, through }`. An effect at a boundary also has `relation` and `boundary`, and `detail` for the variable a config read takes.

`through` lists every call between the boundary's unit and the unit that has the effect, and it is empty when the boundary's unit has the effect itself. An effect has `possible: true` when one of those calls picks its function at run time, since it may run another one.

The `outcome` and `effect` strings are the words the text prints. A program should match on `relation` and `boundary` rather than parse them.

### Causes and modules

`causes` entries are `{ from, change, outcome, at, notAt, covered }`. `at` lists the boundaries that got the line, `notAt` the ones the wrapper runs on that didn't, and `covered` how many it runs on.

The line is left out of the `outcomes` of each boundary in `at`. A boundary that doesn't have anything else left is left out of `boundaries`, as it is from the text.

`modules` is `{ writers, crossings: { gained, lost } }`. Each entry in `writers` is `{ store, before, after }`, with the writing modules on each side. Each crossing is `{ from, to, caller, callerFile, call, target, targetFile }`, where `call` is the call as the caller's source writes it.

### Extra detail in the JSON

The JSON ignores `--budget` and `--chain`, and it lists every outcome of a boundary that came or went, where the text lists the first few.

A field added to this output keeps `version` at 1. Renaming or removing one would change it.

## `suss inspect --flow`

You give `--flow` a request, and it works out which code ends up serving it and prints the chain of hops that get it there.

```
$ suss inspect --flow "GET https://shop.example.com/api/orders/123" --dir summaries/
GET https://shop.example.com/api/orders/123
in by ShopAlb, declared in cloudformation:fixtures/aws-alb/template.yaml

Served by, as the declarations settle it:

  ShopAlb
    -> ShopHttpsListener   ShopHttpsListener belongs to ShopAlb
    -> OrdersTargetGroup   OrdersListenerRule takes it (priority 10; path-pattern /api/orders/*)
    -> OrdersTaskDefinition/orders-app   OrdersTargetGroup fronts it
  OrdersTaskDefinition/orders-app serves it
    all answers it: * /api/orders/*   (src/orders-app/middleware/dispatch.ts)
```

`--flow` walks the routing a set of summaries declares, hop by hop. Point it at a folder that contains both the wiring and the code:

- a deploy template read with [`suss contract`](/reference/cli/contract), for the wiring,
- [`suss extract`](/reference/cli/extract) over the code, for the handlers that respond.

A bare path works too (`"GET /api/orders/123"`). Without a host in the request, suss can't evaluate a host-header rule, and the output shows where the walk stopped because of it.

### Hop certainty

A hop whose rule takes the request outright is certain.

A hop gated on something the declarations leave open, such as an unevaluated condition field or a tie between two rules, is only possible. suss puts the chain containing that hop under its own heading and points at the hop it couldn't decide.

### Unserved requests

The answer tells you where the walk stopped. That is one of these:

- the response a listener's own default action gives it,
- the last node the walk reached, together with the rules there that refused the request,
- a rule that took the request and sent it somewhere suss couldn't resolve. The output then shows the reference the document wrote and why the reader stopped, such as a target that another template declares.

If the wiring branches wider than the answer prints, the output ends with how many chains were left out.

### Shared names

Two documents that both declare a listener called `HttpListener` are two different listeners, and one listener's rules never apply to a request that came in through the other.

Ask about a name they share and suss refuses, listing the documents it found. Add `--entry HttpListener --scope cloudformation:services/beta/template.yaml` to tell it which stack you meant.

### The flow as JSON

`--flow --json` writes `{ request, entry, chains, omitted }`. Each chain is `{ entry, hops, end, certainty }`, and each hop is `{ from, to, edge, certainty }` plus a `match` describing the rule that admitted it.

## Format stability

`inspect` output is meant to be read by a person. If you want to feed what suss extracted into another program, read the summary JSON instead. `inspect` only renders that JSON, and [Summary format](/reference/summary-format) has its stability guarantees.

Within v0, these parts of the rendering stay put across minor versions:

- Grouping by source file, each summary under its file's path header.
- The header line layout, `<name>  (<recognition> <kind> | line N [| <metadata>])`.
- The branch tree keywords `if` / `elif` / `else`, with `-> ` in front of each output.
- The output prefixes `-> <status>`, `-> return`, `-> throw`, `-> render`, `-> delegate`, `-> emit`, `-> void`.
- The effect prefix `+ ` for a call and `+ + ` for a cross-file reference.
- The `→` follow marker, and the `!!` annotations.

These change without warning:

- the tree-decoration characters (`├─`, `└─`, `│`),
- whitespace and column alignment,
- predicate rendering (operator precedence, parenthesization, identifier truncation),
- which `<metadata>` fields appear and in what order,
- the continuation marker text, line-wrap thresholds, and colour codes.

## Exit codes

| Form | Exits `0` | Exits `1` |
|---|---|---|
| `inspect` | It rendered. | The file is missing or isn't valid summary JSON; a flag `inspect` doesn't take; `--changed-files`, `--budget` or `--chain` without `--diff`; `--diff` with fewer than two files; an `--at` target that doesn't match anything, or `--at` with `--diff` or `--flow`; or, run without arguments, a project that doesn't match any pack. |
| `inspect --flow` | It worked out an answer, including when it can't find anything that serves the request. | The request wouldn't parse, there were no summaries to read, or the entry node is ambiguous. |

[Exit codes](/reference/cli/exit-codes) lists what every command returns to the shell.
