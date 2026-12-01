---
title: suss contract
description: Turn an OpenAPI document, a deploy template, a schema or another declared source into summaries that pair with extracted ones.
---

# `suss contract`

`suss contract` reads a contract somebody already wrote down, such as an OpenAPI document or a CloudFormation template, and turns it into summaries. Run it on the declared side of a boundary so `check` has something to compare your code against.

```bash
$ suss contract --from openapi openapi.json -o summaries/provider.json
Wrote 19 summaries to /home/dana/petstore/summaries/provider.json
```

`contract` writes the same summary JSON that [`extract`](/reference/cli/extract) writes, so [`check`](/reference/cli/check) pairs a declared boundary with an extracted one the same way it pairs two extracted ones. Put both files in one folder and run `suss check --dir` over it.

## Flags

```
suss contract --from <source> <spec> [--code-scope <instance>=<dir> ...] [--allow-empty] [-o <output.json>]
```

| Flag or argument | What it does | Default |
|---|---|---|
| `--from <source>` | Which kind of source to read. One of the [sources below](#sources). | required |
| `<spec>` | A local path or an `http(s)` URL. | required |
| `--code-scope <instance>=<dir>` | Where a deployable unit's code is. Repeatable. Terraform only. See [Saying where a unit's code is](#saying-where-a-unit-s-code-is). | none |
| `--allow-empty` | Exit 0 when suss doesn't read a boundary from the file. | off |
| `-o`, `--output <path>` | Write the summary JSON to a file. | stdout |

## Sources

| `--from` | What the path points at |
|---|---|
| `openapi` | An OpenAPI 3.x or Swagger 2.0 document, JSON or YAML. A document split across files is read whole: each `$ref` to another file is resolved relative to the file it is written in. |
| `cloudformation` | A CloudFormation or SAM template, JSON or YAML: API Gateway routes, SQS event source mappings, Lambda environment. |
| `terraform` | One `.tf` file, or the directory a module lives in, since a module states its resources across several files. AWS and Google resources are both read. |
| `serverless` | A Serverless Framework service file, or the directory it is in. `${self:...}` resolves against the document; a reference a deploy supplies keeps its token. |
| `wrangler` | A Cloudflare Worker's `wrangler.toml` or `wrangler.jsonc`, or the directory the Worker lives in. |
| `appsync` | A CloudFormation template with `AWS::AppSync::*` resources. |
| `prisma` | A `schema.prisma` file, or the folder of a schema split over several files. |
| `graphql` | A GraphQL SDL file. Each Query, Mutation and Subscription field becomes a resolver-kind summary. |
| `graphql-documents` | Committed `.graphql` or `.gql` operation documents, one file or a directory walked recursively. Each operation becomes a client-kind summary, and fragment spreads are inlined across the whole read set. |
| `storybook` | A CSF3 `.stories.ts` or `.stories.tsx` file, or a directory of them walked recursively. |

[Contract sources](/packs/contract-sources) describes what each reader produces.

Team-authored intent docs are not a `--from` source. `suss check` reads them directly:

```bash
suss check --dir summaries/ --intent intent/
```

## What it writes

Without `-o`, the summary JSON goes to stdout. With `-o`, the JSON goes to the file and one line goes to stderr: `Wrote 19 summaries to /path/provider.json`.

When suss doesn't read a boundary from the source, it still writes the empty list, says so on stderr, and exits 1, because an empty file would reach `check` as a side with nothing to compare. Pass `--allow-empty` when that is expected.

### An OpenAPI document with a broken reference

For an OpenAPI document, stderr also lists each file a `$ref` points to that could not be read, and each `$ref` that points at nothing.

| Behind a broken `$ref` | What happens to it |
|---|---|
| A path item | It is left out. |
| A parameter | It is left out, since it has no name to pair on. |
| A response | It keeps its status and loses its body. |

## Saying where a unit's code is

A Terraform configuration says which handler a function runs, and it never says which directory a container's image was built from, because the build happens outside the configuration. So `check` reports a container deployable as `runtimeScopeUnknown` and pairs no code against it.

`--code-scope` gives that directory, one unit at a time:

```bash
suss contract --from terraform infra/ \
  --code-scope api/web=services/api \
  --code-scope worker=services/worker -o infra.json
```

The name on the left is the unit's instance name, the same one on the summary. The path on the right is the directory the unit's code is in.

| The unit | Its instance name |
|---|---|
| A Lambda resource labelled `confirm` | `confirm` |
| The `web` container of a task definition labelled `api` | `api/web` |
| A resource read through a `module` block | `module.orders.writer` |

If two units point at one directory, the directory no longer tells suss which unit a file belongs to. A file in it that states no unit of its own is claimed by both, so it pairs with neither, and `check` says why. Give each unit the narrowest directory that contains only its code.

## Reading from a URL

Given an `http(s)` URL, suss fetches the document, writes it to a temp file, parses it the way it would parse a local file, and deletes the temp file. That covers a vendor spec hosted on GitHub or a docs site.

The extension on the URL path picks the parser: `.json` gets the JSON parser, anything else, including no extension at all, gets YAML.

A summary read from a URL is labelled with that URL, so it still points at where the document came from.

## Exit codes

| Code | When |
|---|---|
| `0` | The source loaded and suss read at least one boundary from it, or ran with `--allow-empty`. |
| `1` | suss didn't read a boundary from the source and `--allow-empty` was not passed; no `--from`, a source that is not one of the ten, no path, a fetch that failed, or a file suss could not parse. |

[Exit codes](/reference/cli/exit-codes) lists what every command returns to the shell.
