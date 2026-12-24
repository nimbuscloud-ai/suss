---
title: Check an agent's edits
description: The suss plugin for Claude Code re-reads each file the agent edits, tells the agent when an edit broke the other side of a boundary, and checks the work against the change list the agent wrote before it started.
---

# Check an agent's edits

The suss plugin for Claude Code watches the edits an agent makes. After each edit, suss reads the project again, compares both sides of every boundary, and tells the agent about any problem that edit introduced. The agent fixes it before you read the diff.

Before the first edit for a request, the agent writes down the behavior changes it intends, and you can read the list. When the agent stops, suss checks what the code now does against the list: what got done, what didn't, and what changed without being asked for.

This all works without using AI. suss reads the code, and the plugin compares two readings and the list.

## Installation

```bash
claude plugin marketplace add nimbuscloud-ai/suss --sparse .claude-plugin plugins && claude plugin install suss@suss
```

The suss repository is a Claude Code plugin marketplace, and that command installs the plugin from it. `--sparse` keeps Claude Code from cloning the rest of the repository. Inside a session, run `/plugin marketplace add nimbuscloud-ai/suss` and then `/plugin install suss@suss` instead.

The Claude Code prompt on [Use suss with your coding agent](/start/use-with-your-agent) has the agent do this for you, after it installs the CLI and runs a first check.

The project needs a `suss.json`, which `npx @suss/cli init` writes. Without one the plugin reads what `init` would pick. When the project doesn't match any pack, the plugin prints one message at session start, saying it isn't checking edits in this session. It stays out of the way for the rest of the session.

The plugin also starts the [suss MCP server](/start/use-with-your-agent). The agent can ask it what reads a table or calls a function before it changes one.

## Example

Take an Express service and a fetch client in one project. The agent adds a 409 to `POST /orders` for a duplicate order, and the hook after that edit blocks:

```
suss: this edit changed POST /orders and introduced a finding to deal with before moving on.

[WARNING] unhandledProviderCase at POST /orders
  Provider produces status 409 but no consumer branch handles it
  provider: src/orders/create.ts::post (src/orders/create.ts:10)
  consumer: web/orders/submitOrder.ts::submitOrder (web/orders/submitOrder.ts:1)
  Fix it in the code. If the behavior is intended, add this rule to .sussignore.yml with the reason, and tell the developer:
    - kind: unhandledProviderCase
      boundary: "POST /orders"
      provider: { transitionId: "post:response:409:4b7ea21" }
      reason: <why this is intended>
  When this kind of finding is expected: https://suss.sh/reference/findings#unhandledprovidercase
```

The agent adds a 409 branch to `submitOrder`, and the next edit's hook says:

```
suss: this edit changed POST /orders and resolved unhandledProviderCase at POST /orders.
```

When the agent stops, you see:

```
suss: what changed since the session started.

2 boundaries changed: 6 outcomes.

~ serves POST /orders  src/orders/create.ts::post  (3 outcomes)
  outcomes
    + responds 409 { error }  when  !(!req.body.sku || !req.body.quantity) && orders.findOpen()
    + responds 201 { id }  otherwise
    - responds 201 { id }  otherwise

~ calls POST /orders  web/orders/submitOrder.ts::submitOrder  (3 outcomes)
  outcomes
    + throw Error  when  !(fetch().status === 201) && fetch().status === 409
    ...
```

The report's changes come from [`suss inspect --diff`](/reference/cli/inspect), and its findings from [`suss check --since`](/reference/cli/check#comparing-with-an-earlier-run).

## Hooks

| Hook | When | What it does | Waits up to | Timeout |
|---|---|---|---|---|
| `SessionStart` | the session opens | Reads the whole project into the session record. This reading is the baseline everything later is compared with. It never blocks. | 85s | 90s |
| `UserPromptSubmit` | you send a message | Keeps your message in the session record, and passes on any result that came in late. When the request has no change list yet, it tells the agent where to write one. It never blocks and never reads the project. | doesn't wait | 5s |
| `PostToolUse` | the agent runs Edit, Write, MultiEdit or NotebookEdit | Reads the project again (the extract cache keeps this cheap), finds the boundaries the edit changed, and compares the findings with the ones from before the edit. | 5s | 8s |
| `Stop` | the agent finishes its turn | Reads the project once more, to catch a write made from Bash, and reports what changed since the baseline, checked against the change list when there is one. | 55s in all, 45s of it for the last edits | 60s |
| `SessionEnd` | the session closes | Stops any suss still running for the session and removes the summaries it kept. | doesn't wait | 5s |

The wait is how long the hook waits for suss to finish reading or comparing. The variables under [Large projects](#large-projects) change it. The timeout is the limit the plugin gives Claude Code. Claude Code stops the hook when it runs that long. Each wait ends a few seconds before its hook's timeout. The hook uses those seconds to reply.

### Feedback after an edit

When an edit introduces a finding the agent should act on, the hook blocks. That puts the finding in front of the agent with the `.sussignore` rule that would accept it.

| What the edit introduced | When the agent hears about it |
|---|---|
| An error | Right after the edit. The hook blocks. |
| A warning at a boundary the edit changed | Right after the edit. The hook blocks. |
| A warning at a boundary the edit didn't change, usually a helper edit rippling through routes | In the report at the end of the turn. |
| A finding at info | In the report at the end of the turn. |
| `boundaryFieldUnused`, `contractOperationUnimplemented`, `messageBusProducerOrphan`, `messageBusConsumerOrphan` or `messageBusUnused`, at any severity | In the report at the end of the turn, since the other half of these is usually the agent's next edit. |
| Nothing new | One line saying what the edit changed. When the edit didn't change a boundary, the hook stays quiet. |

The agent never hears about a finding that was there before the edit. It didn't cause it, and asking it to pay down the project's older findings pulls it away from the task.

The one line says each boundary the way a report prints it, with any variable that came or went:

```
suss: this edit changed runtime-config ACCOUNTS_REGION through getAccountService.
```

A function in the project comes up only with something that moved in it, since the agent already knows which functions it edited.

### The stop hook

When the agent stops, the hook blocks on each new error once, and the agent gets the report with the rule for each. On the next stop the same error is reported without blocking. The loop ends within two stops.

The change list blocks the same way, once per item, as [The change list](#the-change-list) shows.

A stop that passes shows you the report. The baseline moves up to the current code. The next turn's report starts from there.

## CLI version

The hooks run the project's suss, the one `node_modules/.bin/suss` runs, when somebody installed it and it's the plugin's release or newer. Otherwise they run the plugin's copy:

- a `@suss/cli` installed beside the plugin, or else
- the release the plugin was built against, which `npx` fetches once and caches.

The plugin's version is that release's version. `npx` uses the registry in your own `~/.npmrc` and doesn't read an `.npmrc` in the project.

If your team checks `node_modules` into git, the hooks and the MCP server run the plugin's copy. You see one line about it in each session:

```
The suss plugin runs its own @suss/cli 0.42.4 here instead of the project's @suss/cli 0.43.0, because git tracks files the project's copy loads, such as node_modules/@suss/cli/dist/bin.js.
```

suss loads a [pack of your own](/reference/cli/extract#custom-packs) from the `node_modules` it is installed in, so the plugin's copy can't load one that is only in the project. The report when the agent stops then has a `readFailed` entry that says `Unknown pack` and the pack's name. Install `@suss/cli` and the pack with your package manager instead of checking them in, and the hooks run the project's copy again.

## The change list

Before its first edit for a request, the agent writes down the behavior changes it intends, one per entry, in the words suss uses, and prints the list for you. The plugin's `suss:intent` skill tells it how, and the hook that receives your message tells it where.

You ask for a cancel endpoint, and the agent writes:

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

If it got something wrong, tell it ("409 on a duplicate, not 400"), and it rewrites that entry. [Intent format](/reference/intent-format#the-change-list) lists every field.

### Stop report

When the agent stops, suss compares what the code now does with the list, using [`suss intent check`](/reference/cli/intent#suss-intent-check). Along the way this agent also gave `POST /orders` a 409 you didn't ask for. The stop blocks once on it:

```
suss: the code and the change list do not agree yet.
Finish each entry marked not done.
For each boundary marked not asked, revert the change, or add an entry under explained: in .suss/session/<session id>/intent.yaml that says why it stays.

What changed since the session started, against the change list:

2 done, 1 unchecked and 1 boundary changed without being asked for.

done        + POST /orders/{id}/cancel responds 200, 404  src/orders/cancel.ts::post
            + POST /orders/{id}/cancel writes postgresql:orders [cancelled_at]  src/orders/cancel.ts::post
unchecked   ~ Order.status gains the value "cancelled"
              suss has no boundary spelled Order.status. It can't check this entry.
not asked   serves POST /orders  src/orders/create.ts::post
              + responds 409 { error }  when  !(!req.body.sku || !req.body.quantity) && orders.findOpen()
```

The agent reverts the 409, or keeps it and says why under `explained:`. The next stop passes, and you read the reason in the report:

```
explained   ~ POST /orders responds 409
              why: a second open order for the same sku was charged twice, so POST /orders refuses it
            serves POST /orders  src/orders/create.ts::post
              + responds 409 { error }  when  !(!req.body.sku || !req.body.quantity) && orders.findOpen()
```

### Labels

| Label | What it means | Blocks the stop |
|---|---|---|
| `done` | The code now does what the entry says. | no |
| `not done` | The code doesn't do it yet. | once per entry |
| `not asked` | A boundary changed without an entry asking for it. | once per boundary, until an `explained:` entry keeps it |
| `explained` | A change you didn't ask for, with the reason the agent kept it. | no |
| `unchecked` | suss has no spelling for the entry, such as a new value of a type. | never |
| `unrequested` | The entry's quote doesn't appear in any of your messages. The agent added it without being asked. | no |

A stop blocks once on each entry that isn't done and once on each boundary that changed without being asked for, the same way it blocks once on a new error.

When the list doesn't have any `done` or `not asked` lines, the report adds the diff.

Once a stop passes, the list is filed away, and the next request starts without one. A session without a list gets the report shown in [Example](#example).

### A new environment variable

A new environment variable is an entry too. The agent writes the read as an effect on `runtime-config`, the name suss gives a deployable's environment in every language, with the variable under `fields`:

```yaml
asked: "Make the accounts table's region configurable through a new environment variable, ACCOUNTS_REGION."
changes:
  - adds: { reads: runtime-config, fields: [ACCOUNTS_REGION] }
```

On a Lambda service with a SAM template, that entry is done once the code each function runs reads the variable, even when the read happens once at startup, outside the handler.

It also covers the template declaring the variable. The stop doesn't ask about the new parameter or the environment entries separately:

```
done        + reads runtime-config [ACCOUNTS_REGION]  cloudformation:template.yaml::GetAccountFunction, cloudformation:template.yaml::UpdateAccountFunction
```

Without that entry, the stop lists each function's changed environment as not asked, with the variable the template now declares and the helper that reads it.

### A renamed GraphQL field

A renamed GraphQL field is two entries, the old field removed and the new one added, and the client query that selects it is a separate change. The agent can write a field without the `gql:` suss prints in front of it, as long as only one boundary matches:

```yaml
asked: "Rename the shortDesc field on Listing to shortDescription, in the API and in the listing card."
changes:
  - removes: Listing.shortDesc
  - adds: Listing.shortDescription
  - changes: query ListingCard
```

A list that says `changes: Listing.shortDesc` instead blocks the stop once, with a reason saying the diff shows the field removed and how to write a rename.

### Check failures

A list the agent wrote wrong, one that doesn't parse or uses a field the format doesn't have, blocks the stop once so the agent can fix it.

When suss itself can't run the check, the stop doesn't block. That happens when it ran out of time, crashed, or is a release without `suss intent check`. You get the report of what changed, with one line saying why the list wasn't checked.

### Slash commands

| Command | What it does |
|---|---|
| `/suss:intent` | Prints the current list. |
| `/suss:keep-intent` | Writes the list as boundary intent documents in `intent/`, with your request as each one's purpose. [`suss check --intent`](/guides/check-against-intent) checks the code against those documents on every later run. |

## Large projects

A hook that runs out of time doesn't print anything and lets the agent carry on. suss keeps reading in the background and writes what it found into the session record. The next hook of any kind delivers it first. A result can arrive late, but it's never lost.

On a small project an edit is read in about a second. On a project of a few thousand files it can take longer than the 5 seconds an edit's hook waits.

To give the hooks more time, set these in the environment Claude Code runs in, in milliseconds:

| Variable | Default | What it bounds |
|---|---|---|
| `SUSS_SUPERVISOR_START_MS` | 85000 | How long session start waits for the first reading. |
| `SUSS_SUPERVISOR_EDIT_MS` | 5000 | How long an edit's hook waits for its result. |
| `SUSS_SUPERVISOR_STOP_MS` | 45000 | How long a stop waits for the last edits to be read, before it compares. |
| `SUSS_SUPERVISOR_COMPARE_MS` | 60000 | How long each comparison a stop runs may take, the change list check among them. |

Claude Code still stops each hook at the timeout in the [hook table](#hooks). A wait set longer than that doesn't give the hook more time, and the result arrives with a later hook instead.

The hooks tell the agent about every new finding, each low-confidence one with its reason, and list the findings one cause explains once. Set `SUSS_SUPERVISOR_CONFIDENCE=high` to leave the low-confidence findings out of what the agent is told and of what keeps it from stopping, the way [`suss check --confidence high`](/reference/cli/check) does.

## The session record

Everything the hooks keep is in `.suss/session/<session id>/` under the project, and a `.gitignore` there keeps it out of version control. It has:

- your messages and the queue of edits,
- the results the hooks delivered,
- every stop report, as plain JSON,
- each change list the agent wrote.

The summaries the comparisons use are removed when the session ends. The rest stays for you to read.
