---
title: Report a problem
description: How to tell the suss maintainers about a wrong finding, a missed bug, a library suss has no pack for, a crash, or a slow run, what a report link fills in, and how to write a reproduction with made-up names.
---

# Report a problem

`suss feedback` drafts a report and gives you a link to the GitHub form for it. suss posts nothing. You read the draft, open the link, and decide what to send.

```bash
npx @suss/cli feedback wrong-finding
```

From an agent, the `suss_feedback` tool does the same thing and tells the agent to show you the draft and the link. When suss crashes, it prints the link itself, and so do the Claude Code plugin and the inspect-diff Action's comment.

## The five kinds

| Kind | When to use it | Where it goes |
| --- | --- | --- |
| `wrong-finding` | `check` reported a problem your code does not have, or described one wrongly. | An issue |
| `missed-bug` | Your code has a bug suss did not report, or an answer left out something suss should have read. | An issue |
| `support-request` | Your project uses a library, framework or file format suss has no pack for. | The Ideas discussions |
| `crash` | suss stopped with an error or a stack trace. | An issue |
| `slow` | suss takes too long. See [Time a slow run](#time-a-slow-run). | An issue |

`suss feedback` with no kind lists all five with a link each. Add `--json` to get the same as JSON.

A support request starts with a search. Before the form, suss gives you a search of the [Ideas category](https://github.com/nimbuscloud-ai/suss/discussions/categories/ideas) for the library. If someone has asked already, vote for that request with a thumbs up. Votes decide which packs come next, so one request with ten votes counts for more than ten separate requests.

```bash
npx @suss/cli feedback support-request --library flask
```

## What a link fills in

A link opens a public form, so it fills in only values that tell a stranger nothing about your code:

- the suss version
- the Node major version, such as `22`
- the operating system family: macOS, Linux or Windows
- the language: TypeScript, Python or Ruby
- a finding kind and severity, such as `boundaryFieldUnknown` and `error`
- a library or pack name, but only when suss already knows the name, because one of its packs reads that library or `init` recognizes it as one without a pack

Each value is checked against a list suss keeps itself. Anything not on its list is left out of the link. A link never contains a file path, a route, a table name, a function name, a finding's description or any of your code, whatever the command was given. A private package such as `@acme-internal/ledger` isn't on any list, so it never reaches a link.

The draft can quote the finding as suss printed it, or the stack trace from a crash, because those help someone reproduce the problem. They can have names and paths from your code in them, so the draft says to remove anything you don't want public before you paste it into the form. Nothing in the draft goes anywhere unless you paste it.

When you pass `--library` with a name suss doesn't know, the link leaves it out and the draft keeps it under "Library or framework". Type it into the form yourself if you're happy for it to be public.

## Time a slow run

A report about a slow run needs three times: with no cache, with nothing changed, and after a small change. suss does different work in each one, and they can be slow for different reasons.

The steps suss spends its time on come from `--timing`, which is a flag on `suss extract`. `suss check` prints every `suss extract` it runs with the time it took. Copy the slowest one and add three flags:

```bash
suss extract --lang typescript -f express --timing --cache-dir ../suss-cache -o ../suss-out.json
```

1. Run it while the `--cache-dir` folder doesn't exist yet. This is the run with no cache.
2. Run the same command again.
3. Add a comment to one source file, and run it a third time.

Each run ends with its steps, the total, and a `cache:` line that says what it reused. [Timing](/theory/pipelines#timing) shows an example. `suss feedback slow` drafts a table with a row for each run.

suss doesn't cache a TypeScript project that has no `tsconfig.json`. All three runs then print `cache: miss (no-manifest)`, and one time is enough.

Paste the lines from `Timing:` to `cache:` for the slow one. They have the names of suss's own steps, with times and counts. The lines around them can have paths and names from your project, such as the path in `Wrote 52 summaries to ...`, so leave those out. Your command can have paths in it too.

A slow run often needs a big project before it shows. The draft has a short script that writes 600 small files with made-up names. Change the files until they look like yours, and time suss on the result. If the made-up project is fast, the three times on your own project still help, and so does what yours has that the script leaves out.

## Write a reproduction with made-up names

A reproduction is the smallest code that shows the problem, and it is the most useful part of a report. It does not need your code. It needs the same pattern: the same framework call, the same kind of argument, the same branch.

Start from what suss read, then rename everything that is yours. Here is a handler from a private service:

```ts
// services/billing/src/routes/invoices.ts
router.get("/internal/invoices/:invoiceId", async (req, res) => {
  const invoice = await ledgerClient.fetchInvoice(req.params.invoiceId);
  if (!invoice) return res.status(404).end();
  res.json({ id: invoice.id, amountDue: invoice.amountDue });
});
```

And the same pattern with made-up names:

```ts
// src/widgets.ts
import express from "express";

const app = express();

app.get("/widgets/:id", async (req, res) => {
  const widget = await store.find(req.params.id);
  if (!widget) return res.status(404).end();
  res.json({ id: widget.id, color: widget.color });
});
```

Keep the parts suss reacts to and drop the rest:

- Keep the framework and the library calls, since those are what the packs read. `express`, `fastapi` and `ActiveRecord` are public, and they are usually why suss read the code the way it did.
- Keep the control flow around the problem, such as the early `return` above.
- Rename routes, fields, tables, functions and files to plain words like widgets, orders and color.
- Leave out everything the problem does not need. If the finding is about one field, one field is enough.

Then run suss on the small version. If it still shows the problem, paste that code and the command into the form. If it does not, the part you removed was what mattered, and putting it back one piece at a time finds it.

## A vulnerability goes by email

Do not open a public issue for a security problem. [SECURITY.md](https://github.com/nimbuscloud-ai/suss/blob/main/SECURITY.md) says where to send it and what counts.
