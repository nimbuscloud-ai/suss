---
title: suss intent
description: List the outcome ids a PRD scenario can link to, check a change against the change list written before it, and keep that list as intent documents.
---

# `suss intent`

`suss intent` works with intent: the documents your team writes about what the code should do, and the change list written before a change.

| Subcommand | What it does |
|---|---|
| [`suss intent outcomes`](#suss-intent-outcomes) | Lists the outcome ids in a folder of intent documents, for a PRD scenario to link to. |
| [`suss intent check`](#suss-intent-check) | Compares a change list, the behavior changes somebody said they would make, with the summaries from before and after the change. |
| [`suss intent keep`](#suss-intent-keep) | Writes a change list's entries as boundary intent documents. |

## `suss intent outcomes`

```
suss intent outcomes --from <intent-directory> [--json]
```

<!-- suss:example -->

`intent/archive-order.intent.yaml` states what one route should do:

```yaml
kind: boundary

name: archive-order
purpose: Take an order off the active list once it has shipped.
audience: the operations console
source: author

boundary:
  transport: http
  semantics: rest
  method: POST
  path: /orders/:id/archive

transitions:
  - id: archived
    when:
      - reads: aws.dynamodb:Orders
        finds: something
    response:
      status: 200
  - id: no-such-order
    when:
      - reads: aws.dynamodb:Orders
        finds: nothing
    response:
      status: 404
```

```bash
suss intent outcomes --from intent/
```

```
intent/archive-order.intent.yaml
  archive-order.archived       POST /orders/{id}/archive  responds 200 when reads aws.dynamodb:Orders finds something
  archive-order.no-such-order  POST /orders/{id}/archive  responds 404 when reads aws.dynamodb:Orders finds nothing
```

The three columns are the link to write, the boundary the document is about, and how the outcome ends and what it turns on. The format has no description field. The last column is built from the outcome's ending and its `when`.

| Flag | What it does | Default |
|---|---|---|
| `--from <path>` | The folder of intent documents to read. | required |
| `--json` | Write the rows as JSON instead of prose. | off |

### Outcome ids

A PRD scenario points at an outcome with `link: <intent-name>.<outcome-id>`. The name is a boundary intent document's `name` and the id is one of the ids under its `transitions`. Both halves come from a document somebody else wrote.

This command lists them for whoever writes the scenario to pick from. A link to an outcome that isn't declared anywhere comes back from `suss check --intent` as `danglingScenarioLink`.

A PRD in the folder is skipped, since a PRD links to outcomes rather than declaring any.

### Outcomes as JSON

`--json` writes one object per outcome, with the file and the line the id is written on:

```bash
suss intent outcomes --from intent/ --json
```

<!-- suss:excerpt -->

```
  {
    "link": "archive-order.archived",
    "intent": "archive-order",
    "boundary": "POST /orders/{id}/archive",
    "outcomeId": "archived",
    "description": "responds 200 when reads aws.dynamodb:Orders finds something",
    "file": "intent/archive-order.intent.yaml",
    "line": 15
  },
```

MCP hosts get the same rows from the `suss_intent_outcomes` tool. [Use suss with your coding agent](/start/use-with-your-agent) sets that up.

### Uncurated drafts

`suss infer intent` gives each outcome it drafts the status code as its id, and renaming those is the first thing curation does. A link to `get-report.200-ok` written today stops pointing at anything once somebody renames that outcome.

A draft's ids are listed separately, under a line warning that they aren't settled, and left out of `--json`:

```
These ids aren't settled. Curation renames the outcomes of an inferred draft. A link to one of these can break:

intent/get-report.intent.yaml
  get-report.200-ok  GET /report  responds 200 when every call reaches this outcome
```

Curating a document means filling in its `purpose` and `audience`, renaming its outcome ids to what your team calls them, and setting `source: "inferred, curated"`. [`suss infer`](/reference/cli/infer) describes the drafting that comes before this.

### Exit codes

| Code | When |
|---|---|
| 0 | At least one curated boundary intent document declares an outcome. |
| 1 | The folder has no boundary intent, or everything in it is still an uncurated draft. |
| 1 | There is no folder at the path `--from` gives. |

A file in the folder that can't be read at all is reported on stderr and passed over.

<!-- suss:unchecked it compares readings of a project from before and after a change, and no fixture keeps both; the plugin's cancelOrder demo plays the same session and its test checks this output -->

## `suss intent check`

```
suss intent check <change-list> --before <dir | file> --after <dir | file> [--prompts <file>] [--json]
```

A change list says, before the work starts, which behavior changes it will make. [Intent format](/reference/intent-format#the-change-list) goes through its fields.

`changes.yaml`:

```yaml
asked: "Add POST /orders/:id/cancel. Cancelling sets cancelled_at ... 404 when the order does not exist."
changes:
  - adds: POST /orders/:id/cancel
    outcomes: [200, 404]
  - adds: { writes: postgresql:orders, fields: [cancelled_at] }
    at: POST /orders/:id/cancel
  - changes: Order.status
    note: gains the value "cancelled"
```

```bash
suss intent check changes.yaml --before .suss/before --after .suss/after
```

```
2 done, 1 unchecked and 1 boundary changed without being asked for.

done        + POST /orders/{id}/cancel responds 200, 404  src/orders/cancel.ts::post
            + POST /orders/{id}/cancel writes postgresql:orders [cancelled_at]  src/orders/cancel.ts::post
unchecked   ~ Order.status gains the value "cancelled"
              suss has no boundary spelled Order.status. It can't check this entry.
not asked   serves POST /orders  src/orders/create.ts::post
              + responds 409 { error }  when  !(!req.body.sku || !req.body.quantity) && orders.findOpen()
```

This command reads the list and the two readings. It says for each entry whether it is done, not done, or something suss can't check, and which changes weren't asked for by any entry.

The [suss plugin for Claude Code](/guides/supervise-an-agent#the-change-list) runs this at every stop, against the change list the agent wrote before its first edit.

| Flag | What it does | Default |
|---|---|---|
| `--before <path>` | The summaries from before the change: a folder, whose files pair with the other side's by name and are compared together, or one file. | required |
| `--after <path>` | The summaries from after it, the same kind of path. | required |
| `--prompts <file>` | The developer's messages, to check each entry's quote against. A `.jsonl` file has one JSON object per line with the message under `prompt`, which is what the suss plugin records. Any other file is one message. | none |
| `--json` | Write the verdicts as JSON. | off |

### Done entries

| Entry | Done when |
|---|---|
| `adds: <boundary>` | The diff shows the boundary added or changed, and each outcome the entry lists is an outcome of a unit that serves the boundary now. |
| `changes: <boundary>` | The diff shows the boundary changed, and each outcome the entry lists is one that is new or changed there. |
| `removes: <boundary>` | Without outcomes, the diff shows the boundary removed. With outcomes, each one was an outcome of the boundary before the change and isn't one after it. |
| `adds: { writes: S, fields: F }` at `B` | A request through B now reaches a write of S that states every field in F, and didn't before. Without an `at`, any boundary counts. |
| `adds: { reads: runtime-config, fields: [V] }` | The code a deployable runs now reads the environment variable V and didn't before. That includes code that runs once at startup, such as a service built outside the handler, which a request doesn't reach. |
| `removes: <effect>` at `B` | A request through B reached the effect before and doesn't now. |
| `changes: <effect>` at `B` | The diff shows B changed, and a request through B reaches the effect now. |

An effect is compared the way the `results` line of an intent document is, through whatever the request calls on the way.

### Boundary spelling

A boundary is spelled the way [`suss ask`](/reference/cli/ask) spells one. A route or a `system:name` has to pick out one boundary exactly: `POST /orders` isn't `POST /orders/:id/cancel`, and `:id` and `{id}` are the same.

Any other spelling is read the way `suss ask` reads it. A GraphQL field written `Listing.title`, for example, means `gql:Listing.title` when it doesn't match another boundary on either side, and the report prints it as `gql:Listing.title`.

A deployable's environment is spelled `runtime-config` in every language, and the variable goes under `fields`. The diff lists a deployable, such as a Lambda function a SAM template declares, as `runtime-config:<logical id>`, and an entry can give that as its `at` to ask about one function.

### A rename

A rename is two entries, a `removes` for the old name and an `adds` for the new one, because the diff shows the old boundary removed and the new one added:

```yaml
changes:
  - removes: Listing.shortDesc
  - adds: Listing.shortDescription
```

A `changes` entry about the old name is not done, and its reason says the diff shows the boundary removed. suss doesn't read a new name out of a `note`, since a note is words for the developer.

### Unchecked entries

An entry is unchecked when its subject isn't a boundary on either side and isn't spelled like one. Spelled like one means a route such as `POST /refunds`, or a `system:name` such as `postgresql:refunds`.

- A member of a type that doesn't have any boundary, such as `Order.status` in a service without a GraphQL schema, is unchecked.
- So is a spelling that could mean more than one boundary, such as `Listing` when the type has several fields. Its reason lists the boundaries it could mean.

An unchecked entry never fails the run.

### Changes not asked for

Each line of the diff at a boundary, the lines [`inspect --diff`](/reference/cli/inspect#reading-a-diff) prints, is either asked for by some entry or not asked.

- A line is not asked when its boundary isn't the subject or the `at` of any entry.
- At a boundary an entry is about, every effect is asked for, and so is every line of a client calling it. An outcome of the handler's own body is asked for by a boundary entry that lists that outcome, or doesn't list any. An outcome the handler had before as well, whose condition moved because of a new branch beside it, is asked for by any entry about the boundary.
- An effect entry without an `at` asks for that effect at every boundary, which covers a helper that many routes call.
- An entry about reading a variable also asks for the line where a deployment template starts declaring it.
- An outcome a wrapper brought is listed apart under `wrapper` and never counts either way.

A line that isn't asked for by any entry, and that an `explained` entry covers by the same rules, is listed under `explained` with the reason. Anything left over is not asked, one item per boundary.

### Quote check

With `--prompts`, the quote an entry gives, its own `asked` or else the list's, is checked against the messages. Case, spacing and the kind of quote mark don't matter, and `...` in a quote matches any stretch of the message.

An entry whose quote isn't in any message, or that doesn't quote anything, is listed under `unrequested` with its verdict, for the developer to read. It doesn't fail the run.

### Verdicts as JSON

`--json` writes `{ version, entries, notAsked, explained, fromWrappers, text }`.

| Key | What it has |
|---|---|
| `entries` | One per entry, with `said`, `verdict` (`done`, `notDone` or `unchecked`), `reason`, `units`, `asked` and `requested`. |
| `notAsked` | One item per boundary with its `lines`, and an `identity` that stays the same for as long as those lines do. A caller can use it to act on each change once. |
| `text` | The report the command prints without `--json`. |

From Node, the same comparison is `checkIntent` in `@suss/cli`.

When the change list itself is missing, doesn't parse or doesn't fit its schema, `--json` writes `{ version, error, rejected }` instead. `rejected` is `{ file, problems }`, and each problem is `{ path, message }`.

Any other failure writes `{ error }` alone, unless suss stopped before it could write anything.

### Exit codes

| Code | When |
|---|---|
| 0 | Every entry is done or unchecked, and every change is one an entry asked for or an `explained` entry keeps. |
| 1 | An entry is not done, or a boundary changed without an entry asking for it. |
| 1 | The change list doesn't fit its schema, or `--before` and `--after` are missing, are one folder and one file, or have no summaries file in common. |

## `suss intent keep`

```
suss intent keep <change-list> --dir <dir | file> --audience <text> [--into <directory>]
```

Once the work is done, `keep` writes one `kind: boundary` document for each boundary the list's `adds` and `changes` entries are about:

```yaml
kind: boundary

name: post-orders-id-cancel
purpose: Add POST /orders/:id/cancel. Cancelling sets cancelled_at ... 404 when the order does not exist.
audience: the web client
source: author

boundary:
  transport: http
  semantics: rest
  method: POST
  path: /orders/:id/cancel

transitions:
  - id: 200-ok
    when:
      - reads: postgresql:orders
        where: rowCount is not 0
    response:
      status: 200
  - id: 404-not-found
    when:
      - reads: postgresql:orders
        where: rowCount is 0
    response:
      status: 404
  - id: writes-postgresql-orders
    when:
      - reads: postgresql:orders
        where: rowCount is not 0
    results:
      - writes: postgresql:orders
        fields:
          - cancelled_at
```

| Flag | What it does | Default |
|---|---|---|
| `--dir <path>` | The summaries of the code as it is now, a folder or one file. | required |
| `--audience <text>` | Who calls these boundaries, for each document's `audience`. | required |
| `--into <directory>` | Where the documents go. A document already there is left alone. | `intent/` |

### Document contents

| Part of the document | Where it comes from |
|---|---|
| A transition | Each outcome a boundary entry lists compiles to one transition, and an effect entry compiles to one transition with its `results` line. |
| `purpose` | The request the entries quote. |
| `source` | Always `author`. |
| Each `when` | The condition the code has for that outcome now, written the way [`suss infer intent`](/reference/cli/infer#suss-infer-intent) writes one. |

A `removes` entry doesn't compile to a document, because a document states what a boundary does.

It leaves out a boundary that isn't served by anything in `--dir`, a boundary whose entries don't quote a request, an effect entry without an `at`, and a file that is already there. It also leaves out a file that is a link out of the repository, or is in a folder that is one. Each one gets a line with its reason under `Left out:`.

To keep the documents in another repository, pass that folder's own path with `--into`.

### Exit codes

| Code | When |
|---|---|
| 0 | At least one document was written. |
| 1 | It didn't write a document, or `--dir` or `--audience` is missing. |

[Exit codes](/reference/cli/exit-codes) lists the other commands.
