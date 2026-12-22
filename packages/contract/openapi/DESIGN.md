# Design of `@suss/contract-openapi`

The [README](./README.md) lists what this contract reader produces from OpenAPI 3.x and Swagger 2.0 documents.

## Multi-file `$ref` rewriting and broken refs

`readSpecFiles` in `src/specFiles.ts` parses the root `.json` or YAML file and walks every object carrying a string `$ref` (visiting YAML anchor targets at most once so shared objects aren't rewritten twice). Relative file paths in `$ref` are resolved against the directory of the file containing that `$ref` and rewritten into root-relative keys. External `$ref` values with a URI scheme (`https:...`) aren't fetched.

Missing referenced files are reported once on stderr (or pushed into `options.warnings`), and up to 10 dangling internal `$ref` targets are listed individually before summarizing the remainder. A broken path-item or parameter `$ref` is omitted; a broken response `$ref` preserves its HTTP status code with a `null` body; and a recursive or dangling schema `$ref` resolves to `{ type: "ref", name }`.

## Status ranges, `default`, and version-aware nullability

Each operation emits a `handler` summary with `confidence: { source: "derived", level: "high" }` and attaches an `HttpDeclaredContract` (`provenance: "derived"`) under `metadata.http`:

- Range keys (`1XX` through `5XX`, case-insensitive) emit a transition with `statusCode: null` and `metadata.http.statusRange: { min, max, spec }`, plus an entry in `declaredContract.responseRanges`. In `suss check`, a consumer handling at least one concrete code inside `[min, max]` satisfies the range without needing branches for every status in the hundred-code block.
- `default` emits the summary's `isDefault: true` transition (`statusCode: null`) and `declaredContract.defaultResponse`, telling the checker that additional consumer status branches aren't dead without forcing callers to write a catch-all branch.
- Nullability follows the root document's `SpecVersion` (`2.0`, `3.0`, or `3.1`+): positions where the version cannot express nullability (any Swagger 2.0 schema lacking boolean `x-nullable`, or a bare `$ref` in OpenAPI 3.0 where sibling keywords are ignored) receive `{ type: "null", unstated: true }` so body checks treat nullability as unspecified rather than forbidden.
