---
title: suss ask
description: The eleven questions suss answers about a codebase from summaries on disk, how each one is written, the flags, and the JSON it produces.
---

# `suss ask`

`suss ask` takes one question about a codebase and works out the answer from the summaries `suss extract` already wrote. You write the question in one of the eleven forms below, naming a boundary or a unit, and you get one answer back.

```
$ suss ask "what writes s3:acme-archive" --dir summaries/
1 unit writes s3:acme-archive:
  archiveOrder (src/orderArchive.ts:7) through client.send

s3:acme-archive is provided by main.tf::aws_s3_bucket.archive.
```

Pass `--json` when a program reads the answer. Run `suss ask` without a question to print the eleven forms. [Ask about a codebase](/guides/ask) walks through what each answer looks like on a working project.

## The eleven questions

Each one is written in these words. You fill in the placeholders, and the other words have to match.

| Question | What comes back |
|---|---|
| `what can I project from <boundary>` | What the boundary declares: the fields a store serves, the statuses a contract declares, the env vars a runtime takes. Also written `what does <boundary> declare`. |
| `what reads <boundary>` | Every unit that reads it, with the file, the line and the call. |
| `what writes <boundary>` | The same, for writes. |
| `what invokes <boundary>` | Every unit that calls a deployed unit by name, such as one Lambda invoking another. |
| `what calls <unit or boundary>` | Every unit that calls it, with the file, the line and the call. See [Callers](#callers). |
| `what does <unit> reach` | Every boundary a file or a summary goes through, and whether it reads, writes or invokes each. |
| `what reaches <target>` | Every boundary whose unit ends up going through the target, however many calls away, and the calls it took to get there. See [Reach](#reach). |
| `what does <package or unit> provide` | Every boundary it provides, one per line, sorted by boundary key. Also written `what does <package> export`. |
| `how is <unit or boundary> used` | Every call into a helper, a class or a boundary, grouped by what each call passes into the boundary, then the callers and what reaches them. See [Helper usage](#helper-usage). |
| `why does <unit> reach <target>` | One call chain from the unit to a boundary, a function or a package export, with each written hop's resolution proved from source. See [Reach](#reach) for which chain it shows. |
| `why does <name> at <file>:<line> resolve to <target>` | The chain from a written name to the function it comes down to, one reason per hop. |

```bash
suss ask 'what can I project from aws.dynamodb:editions#by-publication'
suss ask 'what reads aws.dynamodb:editions'
suss ask 'what writes aws.dynamodb:editions'
suss ask 'what invokes unit:lambda ReportBuilder'
suss ask 'what calls src/editions/dao.ts'
suss ask 'what does src/editions/dao.ts reach'
suss ask 'what reaches src/editions/dao.ts'
suss ask 'what does @suss/checker provide'
suss ask 'how is src/editions/dao.ts used'
suss ask 'why does src/editions/dao.ts reach aws.dynamodb:editions'
suss ask 'why does handler at src/app.ts:12 resolve to createHandler'
```

## Flags

```
suss ask "<question>" [--dir <directory> | <summaries.json>] [--project <directory>]
         [--all] [--json] [-o <output>] [--cache-dir <path>]
```

| Flag or argument | What it does | Default |
|---|---|---|
| `"<question>"` | One of the eleven forms above. Without a question, `ask` prints the list and exits `0`. | none |
| `--dir <path>` | The folder of summary files to read. A note an incomplete extract left in it is read for what it says, not as summaries. | none |
| `<summaries.json>` | One summary file, as a second positional argument after the question. | none |
| `--project <path>` | Where the source is, for a why question. It is also the project `ask` reads when it isn't given any summaries. | the working directory |
| `--all` | List every unit the answer picked out. Without it a long answer stops after ten and reports how many are left. | off |
| `--json` | Write the answer as JSON instead of text. Unaffected by `--all`: it always lists every item. | off |
| `-o`, `--output <path>` | Write the answer to a file. | stdout |
| `--cache-dir <path>` | Where the extraction cache goes when `ask` reads the project, or a why question reads source. See [Cache and files](/reference/cli/#where-suss-writes). | `.suss/cache` under the project, or `SUSS_CACHE_DIR` |

### Reading the project

Given neither `--dir` nor a file, `ask` reads the project first, the way a bare `suss check` does, and answers from what it read. A `why does <name> at <file>:<line>` question skips that read and goes straight to the source.

### Why questions

A why question reads source as well as summaries, and reports it when the two don't line up.

It loads the packs a bare `suss extract` of the `--project` folder would load: the ones `suss.json` lists, or the ones `suss init` would pick. A step only a pack declares, such as a finder giving back its model, is explained too.

## Symbol shorthand

Five of the forms have a symbol spelling, for a question you type often.

| Shorthand | The question it means |
|---|---|
| `<- <unit or boundary>` | `what calls <unit or boundary>` |
| `<unit> ->` | `what does <unit> reach` |
| `r<- <boundary>` | `what reads <boundary>` |
| `w<- <boundary>` | `what writes <boundary>` |
| `<unit> -> <boundary> ?` | `why does <unit> reach <boundary>` |

The operators are symbols such as `<-` and `->` because a boundary key already contains `:`, `.`, `#` and `/`, and suss needs a separator that can't appear inside the subject you are asking about.

`how is <unit> used` has no symbol form. Each arrow asks about one direction of the calls, and this question looks both ways: at the calls into the helper, and at the routes that reach them. A variant of `<-` would be easy to mistake for `what calls`.

## Spelling the subject

| Subject | How to write it | Example |
|---|---|---|
| A boundary | The way reports spell it. A shorter spelling covers more. | `dynamodb:editions` covers every index on that table |
| One route | A method and a path. | `GET /articles` |
| Every route with some words | The path alone. | `/articles` |
| A unit | A file, a `file:line`, a summary id, or a function name, the way `--at` spells one. | `src/editions/dao.ts` |
| A package export | `fn:<package>::<export>` | `fn:@suss/datalog::evaluate` |
| A package | Its name. | `@suss/checker` |
| A module | The name `suss.json` gives it. | `billing` |

### A boundary

A boundary is spelled the way reports spell it, and a shorter spelling covers more, exactly as under [`check --at`](/reference/cli/check#reporting-on-one-thing): `dynamodb:editions` covers every index on that table.

When a spelling covers several boundaries at once, suss lists them all so you can narrow it. A spelling that exactly matches one boundary's name picks that boundary.

### A route

A route written out in full, a method and a path such as `GET /articles`, means only that route. It matches a route with the same method and the same path, whatever each side calls its parameters, the way `check` pairs a client with a route.

`POST /comments/{id}/delete` matches the route a client writes as `/comments/{commentId}/delete`. `GET /articles` leaves out `GET /articles/{slug}/comments` and `GET /admin/articles`, which only share its words. Write the path alone, `/articles`, to cover every route with those words.

### A unit or a package export

A unit is spelled the way `--at` spells one: a file, a `file:line`, a summary id, or a function name. A bare name that is two functions in different places is refused, with both listed.

A package export such as `fn:@suss/datalog::evaluate` resolves to the function behind it. That spelling, the bare name, and `what reads` on the export all give one answer.

### A module

A module that [`suss.json`](/reference/cli/extract#modules-of-one-application) lists is spelled by its name, and means every unit in it. `what does billing reach` walks from all of them, and `what does billing provide` lists its public exports.

The name is tried after a file and before a function name. A name that is both a module and a function is refused, with both listed.

When the units in an answer to `what reads`, `what writes` or `what invokes` belong to modules, each line starts with its module in brackets, and the lines are grouped by module. The JSON adds `modules`, each module with the units it contributed.

## Answers

### Reads, writes and invokes

A service call counts as both a read and a write, since a request sends a body out and gets a response back.

Calling a deployed unit by name does the same two things and is reported as `invokes`, because a service made of Lambdas would otherwise read as every function reading and writing every other one.

### Callers

| Subject | What `what calls` lists |
|---|---|
| A unit | Every unit whose calls the run resolved to it, with the file, the line and the call. |
| A route, a table or a queue | Every unit that calls it from outside, the units `what reads` and `what writes` list, each with what it does there. Then any unit that calls the code serving it as a function. |
| A route | Every consumer `check` pairs with it, with the path each one wrote. |
| A GraphQL field | The client operations whose document selects it, the same ones `check` pairs with it. |

A call that takes its function out of a table, picks a method by a name it works out at run time, or is made on a value whose TypeScript type is a union of classes may run the unit or another function. Its line says it may run either one.

A method called through an interface may run the method of any type that implements it, and the line gives the number of types, as in `which may run Pg.Save, one of 2 types that implement it`.

A client that requests `/search.json` is listed under the Rails route `GET /search`, which serves both.

A unit that serves a route or a GraphQL field gets the answer its boundary gets, since clients call it across that boundary. `what calls Query.listing`, `what calls listing` and `what calls gql:Query.listing` all list the same operations, whether the name matches the resolver, a schema file's entry for the field, or both.

### Reach

When a call on the way takes its function out of a table, the `what does <unit> reach` chain says which function it may run. The JSON item has `possible: true`, since the call may pick another one. `what reaches` marks such a call the same way.

When several chains lead to the same place, suss shows one. It picks a chain where every call surely runs, even if a shorter one goes through a table. Between two of those it picks the shorter one.

`what reaches` lists only the units that serve a boundary: routes, queues, the jobs a consumer runs (such as `bus:sidekiq RefreshWorker`), and package exports. The functions in between are left out.

The answer also counts the calls that didn't resolve to a unit, because a boundary that reaches the target through one of those is missing from the list.

### Package exports

A package is spelled by its name, `@suss/checker`, and the answer gathers its exports wherever they are in the run.

### Provided boundaries

When the unit an item is about provides a boundary itself, the item gives that boundary after the location:

```
discoverUnits (src/discovery.ts:172, provides fn:@suss/adapter-python::discoverUnits) calls decoratedUnits
```

Read the boundary from there. The summary id only spells it out when two summaries share a name.

## Helper usage

`how is` takes a function, every method of a class by the class's name, a file or a module, or a boundary.

The answer lists every call into it, grouped by what each call passes into the boundary. Then it lists the callers by class or module, with the routes and jobs that reach each one, the condition each call runs under, how the helper can fail, and the calls around it suss couldn't follow.

Calls that pass a password, a token or a key are in a group called `<hidden>`, because the summaries don't have the value. Two calls in that group can pass different ones. [Hidden values](/reference/summary-format#hidden-values) says what suss hides.

When a class and a table have the same name, `how is Setting used` asks about the class. Spell the table, `postgresql:settings`, to ask about the table.

```
$ suss ask "how is Setting used" --dir summaries/
Setting (app/models/setting.rb:5) reads or writes storage (ruby-storage). 4 calls from 3 files go into it.

  Through    calls  passes
  enabled?   1      "sync:orders"
  lookup  3      "user:#{@user.id}:theme" or "user:#{current_user_id}:theme" (2), "site:banner"

  Caller              calls  reached by
  OrdersController    2      GET /orders, GET /orders/{id}
  AccountsController  1      GET /account
  SyncJob             1      bus:activejob SyncJob, POST /orders
```

### Grouping

The calls are grouped by what each one passes for the parameters that reach the boundary. `lookup` selects rows by its `key`, and `enabled?` passes its own `key` on to `lookup`. Both are grouped by `key`.

A parameter that doesn't reach a boundary is left out of the grouping, since grouping on every argument would give one group per call.

Each value prints as the source writes it. A part worked out at run time is a hole, and two calls whose values match with the holes blanked are one group, such as the two `user:...:theme` keys above.

A call that leaves a counted parameter out gets the parameter's default when the source writes one as a literal, and says `nothing for <parameter>` otherwise.

### Method parameters

An HTTP helper that takes its method from a parameter groups its calls by the request each one makes:

```
$ suss ask "how is HttpClient.fetch used" --dir summaries/
app/http_client.rb::HttpClient.fetch (app/http_client.rb:9) makes service calls (net-http). 4 calls from 1 file go into it.

  Through  sends                         calls  passes
  fetch    could be GET, DELETE or POST  1      verb
  fetch    DELETE                        1      "delete"
  fetch    GET                           1      "get" by default
  fetch    POST                          1      "post"
```

When the helper picks its request with an `if`, a `case` or a `match` on the parameter, each request is a separate client, and the summary records the tests that pick it. A call makes a request when every one of those tests is true of what it passes, or of the default.

A test every request shares, such as a timeout around the whole body, can rule a request out and doesn't choose between them.

When a test compares the parameter with something other than a literal, or the call passes a value suss can't settle, such as a variable, the call could make any request the tests don't rule out. Its row lists them after `could be`, as the first row above does.

A helper that hands the method straight to the library sends what the call passes, upper-cased. A Python or Ruby keyword argument fills the parameter of its name, wherever the call writes it.

### One helper with several summaries

A function can have several summaries over the same lines, such as the client the net-http pack recognized and the summary reach built. They are one helper here. Its callers are the callers of either, and how it can fail comes from the pack's summary.

A method of the same class that calls the helper is listed as a way through, the way `fetch_quietly` is for `fetch`.

### Callers, conditions and gaps

The reach is the reach `what reaches` uses. An entry point reached only through a call that picks its function at run time is listed after the others, as possible.

Below the callers come the calls that run only under a condition. Then comes what suss couldn't follow around the helper:

- a call inside it that suss stopped at,
- a caller that isn't reached from any entry point in these summaries,
- a call suss couldn't follow elsewhere that has the name of one of the helper's methods, with the entry points that reach the unit making it.

Which `rescue`, `except` or `catch` covers a call isn't read yet.

## JSON output

`--json` writes one object:

```json
{
  "question": "what writes s3:acme-archive",
  "shape": "writes",
  "subject": "s3:acme-archive",
  "found": true,
  "headline": "1 unit writes s3:acme-archive:",
  "items": [
    {
      "unit": "terraform-stores::src/orderArchive.ts::archiveOrder",
      "file": "src/orderArchive.ts",
      "line": 7,
      "via": "client.send"
    }
  ],
  "needs": [
    "s3:acme-archive is provided by main.tf::aws_s3_bucket.archive."
  ],
  "caveats": []
}
```

| Key | What it has |
|---|---|
| `question` | The question as it was asked. |
| `shape` | Which of the eleven was asked: `declares`, `reads`, `writes`, `invokes`, `calls`, `reaches`, `reachedBy`, `provides`, `usedBy`, `whyReaches` or `whyResolves`. |
| `subject` | The boundary or unit the question named. |
| `found` | False when the subject isn't in these summaries at all. |
| `headline` | The first line of the text answer. |
| `items` | One entry for each thing the answer lists, with the fields that shape reports, plus `provides` when the unit serves a boundary. |
| `needs` | What this run would need in order to report more, such as a pack the extract left out for want of an option. |
| `caveats` | What could make the answer wrong. See [`caveats`](#caveats). |

A why answer adds the chain, the hops with their resolution steps, and what the re-evaluation cost.

A question suss doesn't recognize writes `{ question, answer: null, message }` instead.

### `caveats`

- a listed unit suss couldn't fully read,
- a request whose URL suss couldn't read, when the subject is a route,
- a query on a table whose name suss read in part, such as `archive_{table}`, when the subject is a table that name fits,
- queries on a table whose name suss couldn't read at all, when the subject is a table declared in these summaries. The caveat gives the first of them and how many more there are,
- a call suss couldn't follow that uses the subject's name, for `what calls <unit>`,
- a caller without a summary, for `what calls <unit>` when the list is empty. A list with at least one caller can miss another one, and suss doesn't say so there,
- a call it couldn't follow in the code the subject calls, for `what does <unit> reach`.

### `how is` items

In `--json`, each entry in `items` has a `kind`:

| `kind` | Fields |
|---|---|
| `group` | `through`, the method the calls go into; `calls`; `values`, one `{ parameter, value }` per counted parameter with holes as `_`, and `value: null` when the calls leave it out and it has no default; `requests`, each `{ unit, method, possible? }` the calls make, empty for a helper without a client; `spellings`, each way the calls spell those values with its count. |
| `caller` | `owner`, the class or module, or the file for code in neither; `calls`; `units`; `files`; `reachedBy`, each `{ boundary, unit, through, possible? }`, certain ones first. |
| `call` | `caller`, `file`, `line`, `call` as written, `through`, `count`, `values` as written with `fromDefault: true` on a default, `requests`, `group`, `conditions` as printed, and `possible: true` for a call that may run another function instead. |
| `gap` | `gap`, which is `inside`, `unreached` or `unfollowed`; `unit`, `name`, `file`, `line`; `callee` for a call suss stopped at; and `reachedBy` for an `unfollowed` one. |

The answer also has `construct`, with `label`, `file`, `line`, `members`, `touches`, `outcomes`, `calls`, `files` and `entryPoints`.

- Each entry in `touches` is `{ class, recognition }`, where `class` is `service-call`, `storage-access`, `message-send`, `config-read` or `wrapper`.
- Each entry in `outcomes` is `throws`, `returnsNothing` or `responds` with a status and its conditions.

## Exit codes

| Code | When |
|---|---|
| `0` | The question is one of the eleven and its subject is in these summaries, even when the answer is empty. `suss ask` without a question prints the list and exits `0` too. |
| `1` | The question isn't one of the eleven, these summaries don't have anything at the boundary it named, or a why question's chain isn't one the run contains. |

[Exit codes](/reference/cli/exit-codes) lists what every command returns to the shell.
