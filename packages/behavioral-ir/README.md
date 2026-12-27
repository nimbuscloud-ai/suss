# @suss/behavioral-ir

Part of [suss](https://github.com/nimbuscloud-ai/suss), which reads both sides of every call in a repository and says where the two disagree.

Core type definitions and utilities for the suss behavioral intermediate representation.

## What this package is

`@suss/behavioral-ir` defines the types the rest of suss shares. It contains the `BehavioralSummary` interface, which is the canonical output of the extraction pipeline, along with the supporting types such as `Transition`, `Predicate`, `Input`, `Output`, `Effect` and `TypeShape`. It also provides `diffSummaries`, the only runtime utility in this package.

Every other suss package either consumes these types or produces values that conform to them. This package does not depend on any other suss package.

## Where it fits in suss

`@suss/behavioral-ir` has zero dependencies, and every other package builds on it. `@suss/extractor`, `@suss/adapter-typescript`, all framework packs, and the CLI depend on it. It never imports from its suss siblings.

## Status

Stable. The IR types and `diffSummaries` are the public API. The format is also published as a [JSON Schema](schema/behavioral-summary.schema.json) and a [spec document](../../docs/reference/summary-format.md), so consumers in any language can validate and interpret summaries without a runtime dependency on this package. The note a read writes beside its summaries when it couldn't read everything has a [JSON Schema](schema/unread-note.schema.json) too.

## Unread record

`src/unread/` defines the parts of a run that weren't read, such as a read that ran out of memory, a pack left out because an option it needs wasn't given, or a folder of Vue files. Each part says where the code is and which sides of a boundary it could be. `unreadPartsOfNote` gives the parts of a note, whichever version of suss wrote it. `unreadLine` gives the words for a part as a list item, and `unreadClause` gives them as the start of a sentence.

## Hidden values

`hideSecrets` writes `<hidden>` in place of texts that look like a password, a token or a key. It goes through everything a summary has, so a new field needs no change here. `hiddenValues.ts` decides by a text's name or its form, `hiddenText.ts` finds the values inside quoted source and URLs, `sqlText.ts` does that for SQL statements, and `hiddenSummaries.ts` walks a summary and knows which name belongs to which value.

Every run does this for all its summaries, and almost none of what's in them can be a secret. So `hiddenHints.ts` first searches a summary for each key and text that could be a reason to hide something, and the walk goes only into the objects that lead to one. The search is one short loop that tries every way to read a name on every text, so it can find too much and never too little. `hiddenRules.ts` has the rules for both. The walk can only use a name that was read there, and a random test compares its results with and without the search.

Before the rules look at a text, `mayHaveSecret` checks that it has a word such as `token` or the start of a known kind of key in it. Most texts have neither. The words come from the list that decides about names, so a new word there needs no change in the check. A new kind of key needs its start in `mayHaveSecret.ts` too. A test reads thousands of texts with the checks switched on and off, cut off in the middle and in other alphabets among them, and fails if a check rules out something the rules find.

It runs in three places:

- `composeUnits` runs it before it composes, because a cache has the summaries from before that step. A first run and a run from the cache then compose the same thing.
- The extraction cache runs it on everything it writes, the adapters' records too.
- `summaryFilePieces` runs it on every summaries file, which covers contracts.

None of them changes what it was given. An object with a secret in it is replaced by a new one, so when two summaries share a type definition, both get the same hidden definition and the original stays as it was. The cache gets the hidden one too, and a later run never sees the original.

In one run, only the first of these goes through everything. It remembers the lists of transitions, the type definitions and the metadata objects it gave back, and the later ones skip those. Code that runs after the first one can give a summary new fields or a new list of transitions. It must not put a value from the source into an old list, because suss doesn't look at that list again.

The cache keeps a copy of each summary from before the later steps change it. `markCopy` says which original a copy was made from, and when the original had nothing to hide, nobody searches the copy. When it had something, the copy is searched like any other summary.

Summaries from the cache are marked as hidden with `alreadyHidden`. That stays right when the rules change, because the name of a cache entry includes a hash of this package's build.

After an edit, the cache writes the record of every file again, and for a file that didn't change it puts the parts it read into a new record. `recordFromCache` remembers those parts, and `hideSecretsInRecord` looks only at the others. When one of the others has something to hide, it goes through the whole record, because the same text can be in an old part too. An adapter may not put a value from the source into a part it got from the cache.

A summary that has a secret under one name can have the same text under another, such as the default of `API_KEY` returned as `fallback`. So when a name gives a text away, the summary's other copies of it are hidden too. A plain word such as `development` isn't, because it can be a password in one place and a mode in another.

An adapter puts the value of a constant where the source has only its name, and it writes `"v1:" + API_TOKEN` as one text. That text doesn't say where it's from. So when the evaluator in `@suss/values` reads a text under the name of a secret, it remembers that for the value and for every text computed from it. Whoever writes such a text into a summary calls `withSecrets`, which puts a list called `secrets` on the literal. `hideSecrets` replaces the texts on the list and takes the list off. A text is only on it when suss would hide it beside that name, so the value of `API_KEY_HEADER` isn't.

The list is about one literal. Beside `ADMIN_PASSWORD = "admin"`, a role `"admin"` and a route `/admin` stay as they are. A short secret or a plain word hides all of the text it's in, because the rest of the text would give it away.

A call can say which of its arguments is a secret, and `secretCalls.ts` has the rules for that. In `basic_auth("app", "...")` and `SetBasicAuth` it's the last one after the user's name. In `bearer_auth("...")`, and in a call such as `setToken` or `set_password`, it's the last one. In `headers.set("x-api-key", "...")` and in a list such as `("api_key", "...")` the first text says what the second is. A list can also be two names, as `["password1", "password2"]` is, so there the second text stays when it has only words in it or is the name of a secret itself. A call that only passes a text on, such as `Some("...")` or `new String("...")`, makes no difference.

Some maps have a name beside a text that isn't its value. `envVarSources` says that `DB_PASSWORD` comes from the `platform`, and `containerByConstruction` says which table a class in `src/token.py` has. `hiddenRules.ts` lists them as `unnamed`. Without that a reader would drop the whole map, because `<hidden>` isn't one of the words its schema allows. `hiddenSchemas.test.ts` fills every field of every schema and checks that it still fits after the hiding. It fails for a new map from names to texts until somebody has said which kind it is.

`suss corroborate` runs a handler with the value that a condition asks for. It reads the project itself, so `beforeHiding` can give it the condition as it was. What it writes and prints goes through the hiding again.

suss follows the original texts while it reads code, so hiding them doesn't change a table's name or a pair. The path of a Slack or Discord webhook or of a Telegram bot has a token in it. Only the token is replaced, and the ids before it stay. So the path has as many parts as before, both sides of a pair get the same one, and two webhooks are still two. Any other path that has a secret in it keeps it on both sides. Otherwise a client that reads it from `HOOK_TOKEN` would lose its pair with a server that has it written out.

These texts stay readable although the name beside them has the word for a secret in it:

| Name | Text | Why |
|---|---|---|
| `password` | `Reset your password`, `must contain a number` | It's a label or a message. Three words or more are hidden when none of them is common in labels, as `must`, `your` and `password` are. Two words always stay. |
| `next_page_token`, `pageToken`, `continuation-token` | Up to 32 characters | It says which page comes next. An access token in `PAGE_TOKEN` is longer. |
| `max_tokens`, `tokens_per_minute` | A number of up to seven digits | It says how many tokens there are. |
| `TOKENS_TABLE`, `tokenType`, `TOKEN_TTL` | Any | The last word says it's about a secret. `NON_SECRET_SUFFIXES` lists these words. |
| `AuthorizationError`, `authorizationSurface` | Any | It's about permissions. The header has the word at the end of its name, and `authorizationCode` is a secret too. |
| `token` | `string`, `base64`, `${token}`, `arn:...` | It's a type, an encoding, a place for a value or the address of a secret. |

A text with a known form, such as `Bearer` and a credential, is hidden under all of these names too. A phrase with a common word in it stays readable, and a label in another language can be hidden.

The rules also read whole source files that somebody else wrote. So the time they take has to grow with the length of a text and not with its square. A test gives them a megabyte each of the texts that are slowest to read.

## Minimal usage

```ts
import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

function firstTransition(summary: BehavioralSummary): Transition | undefined {
  return summary.transitions[0];
}
```

## Reading and writing summary files

`@suss/behavioral-ir/files` has the reader and writer every suss command uses. It needs Node's file system, so it is a separate entry point.

```ts
import { readSummaryFile, writeSummaryFile } from "@suss/behavioral-ir/files";

const summaries = readSummaryFile(".suss/code.json");
writeSummaryFile(".suss/copy.json", summaries);
```

`writeSummaryFile` writes one summary per line with no indentation, to a temporary file that it renames over the target once the write is complete. `readSummaryFile` reads that layout a line at a time, so a file larger than one JavaScript string (about 512 MB) still reads, and it validates each summary as it goes. It also reads an indented file small enough to fit in one string. Either way the result equals what `parseSummaries` returns for the same JSON. A file that cannot be read throws a `JsonFileError`, whose `problem` says whether the file was missing, was not JSON, was too large to read whole, or was not summaries. `readJsonFile` and `writeDocumentFile` do the same for any JSON document, without the summary schema. `documentPieces` gives the text of that layout piece by piece, and `writeFileAtomically` writes pieces through the same temporary file, for a caller that hashes the text before it decides where the file goes. The extraction cache writes its manifest, its index and its shards through them.

## More

- [Documentation](https://suss.sh/)
- [Every package and pack suss ships](https://suss.sh/packs/catalog)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

## Coverage

![coverage](../../.github/badges/coverage-ir.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../LICENSE).

---

For the canonical design, see [docs/theory/architecture.md](../../docs/theory/architecture.md).
