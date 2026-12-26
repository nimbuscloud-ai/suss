---
title: suss infer
description: "Draft a file for a person to finish: a dependency stub, one boundary intent doc per boundary, or a PRD built from curated intent."
---

# `suss infer`

`suss infer` writes a first draft of a file that you then finish by hand. There are three subcommands, and each one drafts a different kind of file.

| Subcommand | What it drafts | Where the draft goes | What you fill in |
|---|---|---|---|
| [`suss infer stub`](#suss-infer-stub) | A [dependency stub](/guides/teach-a-dependency), a YAML file that describes what a third-party package's exports do. suss uses it to follow calls into a library whose source it can't read. | `suss/stubs/<package>.yaml` | What each call reaches and what its arguments mean. |
| [`suss infer intent`](#suss-infer-intent) | One [boundary intent doc](/guides/check-against-intent) per boundary in a set of summaries, describing what that boundary does today. | `intent/` | What the boundary is for and who observes it. Then rename the outcome ids to what your team calls them. |
| [`suss infer prd`](#suss-infer-prd) | A product-level document from boundary intent you have already curated, with one scenario per outcome. | Beside the intent it read | The scenarios themselves. suss supplies the link from each one to the outcome it covers. |

Each draft has a placeholder everywhere reading code can't tell you the answer, and suss refuses to read a file that still has one.

`infer` leaves a file alone when it, or a folder it is in, is a link that leads out of the repository, and says which one. To put a draft in another repository, pass that folder's own path with `-o`.

## `suss infer stub`

```
suss infer stub <package> [-p <tsconfig> | --dir <directory>] [-o <file | ->]
```

```
$ suss infer stub axios -p tsconfig.json -o -
# Draft stub for axios, from 2 observed call sites.
# Fill each blank from the package's own source, then delete the notes.
# The statement kinds are in https://suss.sh/guides/teach-a-dependency.
package: "axios"
authored: ""  # who filled the blanks, e.g. agent
from: ""  # what the claims were read from, e.g. crate source at 1.4.2
statements:
  # default.create: 2 calls
  #   src/api-client.ts:7  ({baseURL})
  #   src/petstore-client.ts:15  ({baseURL})
  - kind: performs-call
    export: "default.create"
    system: ""  # what the call reaches: aws.sqs, aws.events, axios
    spec: {}  # aws.sqs and aws.events take { subject: { at: 0 }, payload: { at: 1 } }; axios takes {}
```

The guide to [teaching suss a dependency](/guides/teach-a-dependency#the-file) says what each `system` takes in `spec`. When a filled statement is in a shape the pack doesn't read, `extract` stops and says which field is wrong.

MCP hosts get the same skeleton from the `suss_stub_draft` tool.

| Flag or argument | What it does | Default |
|---|---|---|
| `<package>` | The package to draft a [dependency stub](/guides/teach-a-dependency) for. | required |
| `-p`, `--project <path>` | The tsconfig covering the code to read. | the nearest tsconfig |
| `--dir <path>` | Read this directory, for a project without a tsconfig, or for Python or Ruby. | the working directory |
| `-o`, `--output <path>` | Where the draft goes. `-o -` prints it instead. An existing file is never written over. | `suss/stubs/<package>.yaml` under the resolved source root |

### Languages

What counts as evidence, and what one draft file covers, depends on the language:

| Language | What it drafts | From |
|---|---|---|
| TypeScript | One `performs-call` candidate per export the code calls, with the argument shapes seen at each call site as comments, and `system` and `spec` left blank. | The project's calls into the package. |
| Python | A `re-exports` candidate per module the project imports the package, or a submodule of it, from. `of:` is filled in when the imported names all belong to one known pack. | The project's imports. |
| Ruby | An `extends-base` candidate per superclass spelled from the package that a project class extends, with `class:` filled in and `extends:` blank. | The project's requires and superclasses. |

A Ruby class extending one of graphql-ruby's or rails' own root classes directly is skipped, since the pack already stops there. When it skips every class, the statement is blank with those root classes in a comment.

A Python package can draft one file per imported module. `-o` is only valid when there is exactly one.

suss can't draft a stub for a Go or Rust project yet. The command prints a message about it and exits `1`.

## `suss infer intent`

```
suss infer intent --from <summaries.json | directory> [-o <directory> | --into <directory>]
```

```bash
suss extract -p tsconfig.json -f express -o summaries/code.json
suss infer intent --from summaries/code.json --out intent/
```

```
$ suss infer intent --from summaries/code.json --out intent/
Drafted 4 boundary intent docs in /home/dana/shop/intent, each with purpose and audience left blank. Fill them in, rename the outcome ids to what your team calls them, then set source to "inferred, curated". Until then `suss check --intent` says which files are still waiting.

Boundaries without a document (1):
  - function-call:reachable: it has no key the checker could pair intent against: a function-call boundary needs package + exportPath, or module + exportName where the module is one suss.json lists
```

It writes one [boundary intent doc](/why/kinds-of-contract) per boundary in the summaries, from what the code does today. Pick the boundaries at extract time, with `extract`'s own `--files` and `-f`; `infer intent` drafts every boundary in the file it is given.

| Flag | What it does | Default |
|---|---|---|
| `--from <path>` | The summaries to read, from `suss extract`. Point it at a folder and it reads every `.json` in there, which suits a project that extracts one file per pack. | required |
| `-o`, `--out <path>` | Where the docs go. Docs already there are written over, with a warning first. | `intent/` |
| `--into <path>` | The same folder, for a re-inference kept apart from what you have curated. It refuses to write where intent docs already are. | none |

### Example draft

```yaml
# GET /report, as the code has it today.
# Read from src/server.ts, by way of summaries/code.json.
#
# Written from what the code does, so it doesn't say anything about why. Fill in
# purpose and audience, rename this document and its outcome ids to what
# your team calls them, then set source to "inferred, curated" so findings
# against it count at full severity.
#
# Until the blanks are filled the reader refuses to load this file and
# prints which fields are still blank, which keeps an uncurated draft
# from passing for finished.

kind: boundary

name: get-report
purpose: "" # what this boundary is for, in your words
audience: "" # who observes it: a customer, an operator, another service
source: inferred

boundary:
  transport: http
  semantics: rest
  method: GET
  path: /report

transitions:
  - id: 200-ok
    when: every call reaches this outcome
    response:
      status: 200
      body:
        type: object
        properties:
          report:
            type: string
```

An outcome id comes from the status code, and the body from the shape the handler produces. A body shape the intent schema has no spelling for is left out.

### The `when` field

`when` describes what the branch turned on, using the same verbs `results` takes.

| Part | What it is |
|---|---|
| The subject | A boundary verb whose value is the boundary's name, or `input:` with the path the caller sent. |
| The check | One of `finds`, `is`, `equals` or `has`. |
| `where` | Narrows the check. |

```yaml
  - id: 404-not-found
    when:
      - reads: aws.dynamodb:Invoices
        finds: nothing
  - id: 409-conflict
    when:
      - reads: aws.dynamodb:Invoices
        finds: something
        where: settledAt is set
```

When a guard doesn't fit any of these forms, suss writes it out as a sentence, and a `when` you write as one plain string is valid too.

The last branch spells out its own condition instead of saying `otherwise`. The summary already records its guards as the negations of the ones above it.

These files also get edited by hand, and a word meaning "none of the branches above" would quietly change what the document claims as soon as somebody inserts a transition ahead of it. `otherwise` is reserved for a default branch whose guards the summary never recorded.

### The `results` field

A boundary that isn't HTTP gets a doc the same way, and then `results` says what the transition did at other boundaries:

```yaml
    results:
      - writes: aws.dynamodb:Invoices
        by: [invoiceId]
```

The key is the verb and the value is the boundary's own name, spelled the same way [`suss ask`](/reference/cli/ask) spells it.

A clause can also give `fields`, the columns the access touches, and `by`, what it picks the item out by. suss drafts both when the summary has them.

The checker compares `results` both ways: a declared write the code never makes is an error, and a boundary the code reaches that isn't in any outcome is info.

### Skipped boundaries

Boundary intent covers REST, function-call, message-bus, storage and unit-invocation boundaries. These are reported with the reason instead of drafted:

- a GraphQL, runtime-config or metric boundary,
- a boundary whose summaries never record a transition producing a response, a return, a throw or an effect.

A store is reported too, for a different reason. The checker can't pair a document written against a store. Storage has no identity key. The report tells you what to do instead: write `- writes: aws.dynamodb:Invoices` on an outcome of the boundary that touches the store.

### Curating a draft

Curating a doc means filling in purpose and audience, renaming the outcome ids to what your team calls them, and setting `source: "inferred, curated"`.

The checker uses `source` to set severity. A finding against bare `inferred` intent is downgraded one level, and curation restores it. Until then `suss check --intent` reports which drafts are still waiting.

### Drafting again

Re-inference doesn't keep your edits. It writes the docs again from the current code and overwrites whatever you had curated. Use `--into` to put a fresh run beside the curated one so you can reconcile the two by hand.

## `suss infer prd`

```
suss infer prd --from <intent-directory> [-o <directory> | --into <directory>]
```

```bash
suss infer intent --from summaries/code.json --out intent/
# a person fills in purpose and audience, and renames the outcome ids
suss infer prd --from intent/
```

```yaml
# Why archive-order behaves the way it does, for somebody to write.
# One scenario per outcome it declares, read from intent/.
#
# Each link points at an outcome the boundary document declares, and
# the words beside it are the part only a person can supply:
# the situation, and what should happen in it.
#
# Until the blanks are filled the reader refuses to load this file and
# prints which fields are still blank, which keeps an uncurated draft
# from passing for finished.

kind: prd

title: "" # what this document covers, in your words
purpose: "" # why it matters
audience: "" # who cares about it
source: inferred

scenarios:
  - when: "" # the situation, in your words
    expect: "" # what should happen, in your words
    link: archive-order.order-accepted-for-archiving
```

It writes one PRD per curated boundary intent, with a scenario per outcome and the link already filled in. suss can supply the link because it is only the boundary document's `name` plus the outcome's `id`. Everything else on a scenario is yours to write.

| Flag | What it does | Default |
|---|---|---|
| `--from <path>` | The folder of curated boundary intent to read. | required |
| `-o`, `--out <path>` | Where the PRDs go. | the folder they were read from |
| `--into <path>` | The same folder, for a re-draft kept apart. It refuses to write where PRDs already are. | none |

### Uncurated drafts

It reads the intent folder, and refuses the whole folder when any document in it is still an uncurated draft:

```
$ suss infer prd --from intent/
4 intent doc(s) in /home/dana/shop/intent are inferred drafts with blanks still in them:
  - get-report.intent.yaml
  - get-sessions-id.intent.yaml
  - post-orders-id-archive.intent.yaml
  - post-report.intent.yaml
Write them and set source to "inferred, curated", or take those files out of the intent folder until you do.

A PRD links to outcome ids. Everything in the folder has to load before this can write one.
```

### Curated input

Drafting intent and a PRD in one go would link the scenario to `200-ok`, and renaming that outcome is the first thing you do when you curate. The PRD would then point at an id that isn't declared anywhere, and `danglingScenarioLink` would fire on a file suss wrote itself.

Reading intent instead of summaries also means the command doesn't need extracted code, and neither does the checker: you can check a PRD before the code exists.

### Running it again

A boundary intent a scenario already points at is left alone. Running this again after adding an endpoint writes only what is missing.

## Exit codes

| Subcommand | Exits `0` | Exits `1` |
|---|---|---|
| `infer stub` | A draft was written, or printed with `-o -`. | The project doesn't refer to the package through a call, an import, a require or a superclass. Also when the target file already exists, or `-o` points at one path for a Python package that drafts several. |
| `infer intent` | At least one doc was written. | suss couldn't draft intent for any boundary in the summaries, or `--into` points at a folder that already has intent docs. |
| `infer prd` | At least one PRD was written. | Every boundary intent already has a scenario pointing at it, a document in the folder is still an uncurated draft, or `--into` points at a folder that already has PRDs. |

All three also exit `1` when every draft would go through a link out of the repository.

[Exit codes](/reference/cli/exit-codes) lists what every command returns to the shell.
