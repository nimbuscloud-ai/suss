---
title: Meta and run findings
description: Findings about what suss could read, ambiguous providers, and runs that stopped before comparing boundaries.
---

# Meta and run findings

Meta findings appear in the `findings` list when suss read a side in part or found two providers for one consumer. Run findings appear in the `run` list when the run itself needs attention.

## Meta findings

### `lowConfidence`

**Severity:** info, always low confidence.

suss read something it couldn't compare. It has no finding to make about it.

```
[INFO] lowConfidence
  GraphQL operation "useInvoiceStatusPolling.<anon>.CheckOrderInvoicesStatus" spreads "...Invoice" but suss didn't find a fragment definition with that name, so the fields selected through it were not checked.
  boundary: apollo-client (http)
```

Where suss read a side in part and still has a finding to make, it makes that finding, marked [low confidence](/reference/findings/#confidence). The note is left for these cases:

| What couldn't be read or compared | What went unchecked |
|---|---|
| One of the provider's statuses | Whether the consumer handles it |
| A condition under which the provider returns a status | Whether a consumer branch covers that case |
| Part of a body, such as a spread or a type suss couldn't resolve | The body against the declared schema, or against what the consumer reads |
| The fields the consumer reads on a status | Those reads against the declared contract |
| A function of the project that runs in front of the route, such as one in a Next.js `proxy.ts` | Whether it sends a field the consumer reads off a failure |
| A GraphQL fragment without a definition in the run | The fields selected through it |
| A `return` in the handler that doesn't match any of the terminal shapes its pack looks for (an `unreadOutcome` gap) | What that path returns |

A body that differs at a place suss did read is a [`providerContractViolation`](/reference/findings/rest#providercontractviolation).

**Fix:** add the shape the pack couldn't read to it. Until then the summary is incomplete.

### `unsupportedSemantics`

**Severity:** info.

A pack found a boundary but can't work out its other side. The finding records which reading stopped.

```
[INFO] unsupportedSemantics
  SNS subscription "FromEvents" on topic "EventsTopic" routes to AuditFunction.FromEvents, but the subscription declares a FilterPolicy, and suss pairs a subscription only on its whole topic. suss didn't pair a producer with it, so what reaches it went unchecked.
  boundary: cloudformation (aws.sns)
```

**Legitimate when:** the channel is decided outside the code, by a deploy-time value or a change someone made in a console. The source doesn't state it.

**A bug when:** the source does state it and the pack couldn't follow it. That's a gap in suss, and the reason on the finding tells you where.

It's also reported for:

- an EventBridge rule whose pattern filters `source` or `detail-type` with something other than a list of strings, such as a prefix. Every send on the bus may reach that rule. Neither side is reported as an orphan, and suss doesn't compare what's sent to it.
- a boundary suss can't summarise yet, such as a WebSocket subscription handler or a gRPC streaming method.

### `ambiguousProvider`

**Severity:** warning.

One consumer matched two providers where at most one of them can be right.

```
[WARNING] ambiguousProvider
  GraphQL operation "GetUser" selects "Query.user", which 2 resolvers implement across 2 services (accounts-service, directory-service). The pairing key has no endpoint identity, so this operation pairs with all of them and some of those pairs are wrong.
  boundary: graphql-documents (http-graphql)
```

**Legitimate when:** the two providers are the same route in two documents. Whichever the consumer reaches behaves the same.

**A bug when:** they're different services that happen to share a method and a path. The consumer is being checked against an API it never calls. Every finding on that pair is suspect until the collision is resolved.

#### REST

REST pairing reports it when routes in two different functions match one call equally well, such as two catch-all routes `/:username/:view` and `/:feed_type/:timeframe` for a call to `/admin/stats`.

The framework picks one by the order the routes are declared. suss doesn't read that order. The call pairs with neither.

It also reports it when two services have the path, by a route or by an OpenAPI document in their folder, and the caller's own service has neither. [Two services on one path](/guides/work-across-services#two-services-that-serve-the-same-path) shows what to do about it.

A call that picks its URL, `fetch(isInvite ? "/invites" : "/users")`, reaches each route on different requests. It pairs with both, and suss doesn't report anything.

#### GraphQL

GraphQL pairing reports it when two services have the root field, by a resolver or by a schema file in their folder, and the client's own package has neither. The operation still pairs with both. A field below the root field is reported as unknown only when neither schema declares it.

The subgraphs of an Apollo Federation graph count as one service, because clients reach all of them through the gateway.

It also reports it for a project that sets the Apollo pack's `unboundClients` to `pairWithAll`. There an operation whose client suss can't tie to one service pairs with every schema that has the field, and each schema file counts as a separate service.

Under the default setting that operation is listed as not checked instead.

#### Storage

Storage reports it for a container. A table declared as `{StageName}-orders-blue` and one declared as `prod-orders-{Colour}` both cover `prod-orders-blue`. Each states as much of its name as the other. The run doesn't say which one the code reaches.

The access pairs with neither, and the finding lists the two that were in the way. Where one states more of its name, that one takes the access and there's no finding.

## Run findings

Run findings are a third list, under `run` in the JSON. They're about the run itself, without two sides or a boundary key:

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | Which problem this is. |
| `severity` | `error` \| `warning` \| `info` | |
| `description` | string | What happened. |
| `remedy` | string | What to do about it. A run-level problem has no boundary to point at. The remedy gives the next step instead. |

### `nothingPaired`

**Severity:** error. Emitted by `suss check --dir`, by a bare `suss check` over the project, and by `suss check <a.json> <b.json>` when one of the two files has no summaries, unless `--allow-empty` was passed.

The run didn't pair anything. Every boundary was missing either a provider or a consumer. Without this finding the report would look exactly like one where both sides agreed. The run exits `3`, a code that findings never use.

```
error: nothingPaired
  Read 6 summaries and didn't pair anything. Every boundary in this run was missing a provider or a consumer. suss didn't compare anything.
  Check that both sides of at least one boundary are in the directory. A provider extracted from code needs its consumer extracted too, or its contract read with `suss contract`. `suss inspect --dir` over the same files lists the boundaries each side claims, and two spellings of one boundary is the usual cause.
```

**Legitimate when:** you meant to extract one side. Checking a service against a contract you haven't read yet doesn't pair anything, and that's correct.

**A bug when:** both sides are in the directory and still didn't pair. The two sides are spelling the boundary differently, and `suss inspect --dir` over the same files shows both spellings side by side.

A run that didn't read a single summary gets the same finding, and its description says it didn't read any summaries. A bare `suss check` reports it when the extract didn't recognize anything in the code.

A run with `--intent` that checked at least one intent doc doesn't get one. Checking an intent doc counts as comparing something.

### `mostlyUnpaired`

**Severity:** error. Emitted under `--fail-on-unpaired`.

More boundaries went unpaired than the floor allows. A run that pairs three boundaries out of hundreds otherwise exits the same as one that paired everything, and a CI gate on it goes green.

```
error: mostlyUnpaired
  4 of 5 boundaries didn't have anything to pair with, over the --fail-on-unpaired floor of 1. 1 paired.
  The unmatched lists in this report say which side each boundary is missing. Extract the missing side, read its contract with `suss contract`, or raise the floor if this share is expected.
```

The floor takes a count (`25`) or a share (`50%`).

**Legitimate when:** the corpus is one-sided on purpose and the floor was set for a different mix. Raise the floor, or drop the flag for that run.

**A bug when:** both sides were extracted and the share is still high. The usual causes are unpathed providers, whose routes have a gap message saying why, and two spellings of one boundary.

### `packNeedsConfig`

**Severity:** warning. Emitted by `suss check` over a folder whose extract note (`<name>.incomplete.json`) lists a pack that was left out because it needs an option.

An extract named a pack that doesn't read anything until the project gives it an option, such as the directory `graphql-ruby` looks classes up under, and the option wasn't given.

The summaries are missing whatever that pack would have found, and a check over them that agrees doesn't tell you anything about it.

```
warning: packNeedsConfig
  The graphql-ruby pack doesn't read anything until root is set, for example {"root":"app/graphql"}, so its boundaries are missing from these summaries.
  Write that to a JSON file, pass it as -f graphql-ruby=<config.json> to the extract, and run the check again.
```

It's a warning because when the missing pack leaves the check without anything to pair, the check fails anyway. A run that paired other boundaries passes with this entry beside it.

**Legitimate when:** the pack was named by mistake and the project doesn't use its library. Drop it from the extract.

**A bug when:** the project does use the library. The extract ran without the pack's config file. Its boundaries aren't in the comparison.

### `packPathMissing`

**Severity:** warning. Emitted by `suss check` over a folder whose extract note (`<name>.incomplete.json`) lists a path in a pack config that doesn't exist.

A pack config gave a file or directory, and the path it resolved to doesn't exist.

A relative path is read against the folder the config file is in. A config kept outside the project points somewhere else. The pack ran anyway, and every lookup under that path came back empty.

```
warning: packPathMissing
  The graphql-ruby pack's root is app/graphql in /configs/suss.graphql-ruby.json, and there is nothing at /configs/app/graphql. A relative path is read against the config file, not the project. Whatever the pack would have read there is missing from these summaries.
  Set root to /work/shop/app/graphql in the config file, or move the config file into the project. Then run the extract and the check again.
```

It's a warning for the same reason as `packNeedsConfig`: the rest of the run was read, and a run that paired other boundaries passes with this entry beside it.

**Legitimate when:** the option lists a pattern such as `engines/*` that's meant for a layout this project doesn't have. Remove it from the config.

**A bug when:** the folder or file exists in the project. Give the path as an absolute one, or keep the config file in the project.

### `tsconfigPartlyRead`

**Severity:** warning. Emitted by `suss check` over a folder whose extract note (`<name>.incomplete.json`) lists a tsconfig TypeScript couldn't read in full.

TypeScript reported an error reading the tsconfig of a TypeScript read, or a tsconfig it extends. The usual one is an `extends` that doesn't resolve to anything.

TypeScript then reads the project with its default options in place of the ones that file sets, which means the ES5 library, and code written against a later library reads as something else.

For example, `export const Panel = Object.assign(PanelRoot, { Heading })` isn't a component under ES5, because `Object.assign` has no type there.

```
warning: tsconfigPartlyRead
  /work/shop/packages/ui/tsconfig.json extends @shop/tsconfig/library.json, which doesn't resolve to anything here, so suss read the project with TypeScript's default options in place of the ones that file sets. Code can read differently under those defaults, so summaries can be missing.
  Install the project's dependencies, or point extends at a file that exists. Then run the extract and the check again.
```

It's a warning, like `packPathMissing`, because the rest of the project was read.

**Legitimate when:** the tsconfig sets an option that is newer than the TypeScript suss reads with. The option is left out, and it rarely changes what suss reads.

**A bug when:** the extended config is in the repository and suss still didn't find it, or the project's dependencies are installed and the warning stays.

An `extends` that gives the name of a package in the same workspace resolves without an install.

suss finds the package from the `workspaces` list in `package.json` or from `pnpm-workspace.yaml`, the way the install would link it. Then it reads the config from the package's `exports` or its files.

The extract prints the same problem as a `tsconfig` line in its pack health block.

### `readFailed`

**Severity:** warning. Emitted by a bare `suss check`, and by `suss check --dir` over a folder `suss extract --out-dir` wrote, when one of the project's reads didn't finish.

The read exited with an error, ran past its time limit, or ran out of heap. The summaries it would have written are missing. The other reads finished, and the check compared what they wrote.

```
warning: readFailed
  `suss extract --lang typescript --dir apps/api -p apps/api/tsconfig.json -f express -f pg -f node` was stopped after 20m 0s, the time limit for one read, so the summaries it would have written are missing from this check.
  Pass --read-timeout with more minutes to give it longer, or 0 for no limit. Then run the check again.
```

It's a warning. A run that paired the other reads passes with this beside it. `--fail-on warning` makes it fail the run.

**Legitimate when:** the read is one you don't need, such as a docs site in the workspace. Leave it out of `suss.json`.

**A bug when:** the read exits with an error. Run the command by itself to see the whole error. A read that runs long or out of heap on a project of ordinary size is worth reporting too.

### `contractUnpaired`

**Severity:** info. Emitted by `suss check --dir`, by a bare `suss check`, and by the MCP `suss_check` tool, once for each contract document with operations that suss didn't compare with any code.

Those operations aren't reported as [`contractOperationUnimplemented`](/reference/findings/rest#contractoperationunimplemented), and `unchecked.contracts` in the JSON lists the document. There are three cases.

**Nothing serves or calls the document.** It's the contract either of a service this code calls in a way suss doesn't read, or of a server suss couldn't read.

```
info: contractUnpaired
  openapi/ledger.json declares 3 operations, and suss didn't read anything that serves or calls any of them. suss didn't compare anything with it. It is the contract either of a service this code calls in a way suss does not read, or of a server suss could not read, so none of its operations is reported as unimplemented.
  If this code calls that service, for example through a client generated from the document, there is nothing to do. suss does not read calls made that way yet. If this code serves the document, run `suss extract --explain` to see how far each pack got in reading the handlers.
```

A document whose operations some consumer in the code calls doesn't get this note, because the check compared those calls with it.

**A server wasn't read.** suss found handlers for some of the operations, and the project has a file that serves requests that no read covers. The others may be served there:

```
info: contractUnpaired
  openapi/shop.json declares 5 operations that suss didn't find any code for, and suss didn't read legacy/server.js, which the express pack would read. They may be served there, so they aren't reported as unimplemented.
  The notes on what suss didn't read say how to have it read. Once that code is read, suss compares these operations too.
```

**The app goes into a call suss couldn't follow.** The code hands the app or a router to a function, such as `mountPlugins(app)`, and suss couldn't tell which function runs or what it does with it. Any route may be added in there. When the call has a path, as `app.use("/admin", plugins.router())` does, only the operations under that path are in the note:

```
info: contractUnpaired
  openapi/shop.json declares 5 operations that suss didn't find any code for, and suss couldn't follow `mountPlugins` at src/server.ts:14, which may add routes. There are 2 others like it. They may be served there, so they aren't reported as unimplemented.
  If the code behind that call adds these routes, there is nothing to do. If it doesn't, nothing in this code serves them.
```

**Legitimate when:** the code calls the service through a client generated from the document, such as one OpenAPI Generator wrote. suss doesn't read those calls yet.

**A bug when:** the code serves the document. The pack didn't read any of its handlers, or reads them at different paths than the document gives, such as without a prefix the document's server URL adds. `suss extract --explain` shows how far each pack got.

### `noPackMatched`

**Severity:** error. Emitted by a bare `suss check`, and by the MCP `suss_check` tool, when the project has source in a language suss reads and the packs didn't match anything in it.

suss didn't extract or compare anything. The run exits `4`. `--allow-empty` doesn't change that, because suss didn't run any reads.

```
error: noPackMatched
  suss didn't find anything in /work/orders that matches a pack. There is nothing to read or compare.
  Run `suss init` to see what suss looked for, name a pack yourself with `suss extract -f`, or pass a summaries file.
```

When the tsconfig includes no file and leaves out JavaScript, the finding says that instead, with [how to read it](/guides/fix-an-empty-run#javascript-left-out).

**Legitimate when:** the project uses a framework suss has no pack for. [Write a pack](/packs/write-a-pack) for it, or leave `check` out of this repository's CI.

**A bug when:** the project does use a framework suss reads. Its dependency is probably declared somewhere `init` doesn't look. Name the pack with `-f`.

### `notCovered`

**Severity:** info. Emitted by a bare `suss check`, and by the MCP `suss_check` tool, when the packs didn't match anything and the project has no TypeScript, JavaScript, Python, Ruby, Go or Rust source at all.

suss doesn't cover the repository. The run exits `0`, and the text report is this one line:

```
suss does not cover /work/warehouse. It has no TypeScript, JavaScript, Python, Ruby, Go or Rust source, so there is nothing to compare.
```

**Legitimate when:** the repository is in a language suss doesn't read, such as a dbt project of SQL and YAML.

**A bug when:** the source is there and suss missed it. suss skips dependency and build folders such as `node_modules`, `dist` and `venv`. Source kept only under one of those isn't counted.

### `unreadableInput`

**Severity:** error. Emitted under `--fail-on-unreadable`.

A file in the summaries directory couldn't be read as summaries.

```
error: unreadableInput
  1 file in the directory could not be read as summaries: report.json: suss could not read [...] as summaries. It should be the output of `suss extract` or `suss contract`. What did not fit:
      - <root>: Invalid input: expected array, received object
  Fix or remove the files, or write summaries somewhere reports are not written back to. A truncated extract output and a report saved into the summaries directory are the usual causes.
```

Without the flag the file is skipped with a warning on stderr, and the run's exit code depends on the findings alone. A truncated extract output passes the run. The `--json` body lists the skipped files whether or not the flag is on.

**Legitimate when:** the directory deliberately mixes summaries with other JSON a different tool reads. Move the other files, or leave the flag off.

**A bug when:** the skipped file was written by extract. A truncated output means the extract was interrupted, and a report written back into the summaries directory means an `-o` path pointed at the wrong place.
