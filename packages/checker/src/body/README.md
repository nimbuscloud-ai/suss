# body/

The body checks compare request and response body shapes between providers and consumers, and against declared contracts.

## Place in the pipeline

The `coverage/`, `contract/`, and `consumer/` checkers call these checks once they have grouped summaries into pairs by status code. The body checks flag fields the consumer depends on that the provider declares optional, and report where a comparison could not be finished. When a consumer reads a field that a body provably lacks, `checkResponseMisread` in `coverage/` reports it. That check works out for itself which responses a consumer path runs on.

## Key files

- `bodyCompatibility.ts:checkBodyCompatibility` is the main cross-boundary check. It walks (provider, consumer, status) tuples and, for each one, checks whether the provider covers the set of fields the consumer accesses.
- `bodyCompatibility.ts:analyzeConsumerFields` compares field presence. It returns `match`, `nomatch` or `unknown`, with the fields no variant has and the fields only some variants have listed apart.
- `bodyPath.ts:bodyPathOf` says where in the response body a consumer's value comes from. Narrowing, the nullable read check, the falsy-field guard and semantic bridging all ask it.
- `narrowUnion.ts:narrowShape` drops the union variants a branch's guards rule out, and `readsInConditions` says which body reads in the guards come right after a null check.
- `bodyCompatibility.ts:findOptionalAccesses` flags fields the consumer reads that the provider declares optional, so the consumer should null-guard them. It leaves out a field the consumer can do without, such as `body.note ?? ""`.
- `bodyMatch.ts:bodyShapesMatch` checks whether one body type can be assigned to another. `contract/` uses it to match a declared body against the actual one.
- `unsettledKeys.ts:lowWhereKeysUnsettled` marks a finding low when it cites a key of the provider's body that the extract lists under `unsettledKeys`. `checkResponseMisread`, the body comparison against a declared contract, and `findOptionalAccesses` findings call it with the keys they cite.

## Gotchas

- **Consumer leaves are usually `unknown`.** The IR records which fields the consumer read, but not their declared types. To compare against the provider's body, the code unwraps `expectedInput` through the consumer's body accessors (`bodyAccessorsFor`) to get the body shape. Most leaves end up as `{ type: "unknown" }`, because the consumer never declared what it expected.
- **Spreads short-circuit to `unknown`.** A provider record with unresolved spreads (`{ ...user, ...partial }`) can't guarantee a closed key set. The match result becomes `unknown` so that the check does not report a false negative.
- **Optional fields produce info-level findings.** When a consumer reads `user.email` and the provider declares `email?: string`, the finding suggests a null guard. The field is still present, so the field-presence match succeeds and nothing is reported as a contract violation.
- **A null variant doesn't hide the object.** A body or field declared as an object or null has the object's fields whenever it has any. `analyzeConsumerFields` and `findOptionalAccesses` compare against the variants that aren't null, as do the walks in `coverage/` that ask whether a body has a field. `unionVariants.ts:withoutNull` is the one place that takes the null out. Reading a field off a body or object the provider allows to be null without a null check throws at runtime, and `checkNullableReads` in `coverage/` reports that at low confidence.
- **Narrowing only clears a field.** `narrowShape` drops the variants a branch's guards rule out: a discriminator equality, `in`, truthiness, a null check and `typeof`. A branch's conditions don't say whether a read came before them, as in `const url = body.url; if (body.kind === "note") return url;`. So `coverageOnBranch` decides that no variant has a field against the whole body, and asks the narrowed body only whether a field some variants lack is covered on this branch. A field no variant has is reported at high confidence. A field only some variants have is covered when the guards leave only variants that have it, and otherwise is reported at low confidence.
- **A null check says which empty value it tests.** `x !== null` is true when `x` is missing, so it keeps a variant without `x`. `x !== undefined` lets a null through, so it doesn't count as a null check for a later read. `x != null` tests both. The adapter records the strict form in the predicate's `strictly`, and `emptyValuesMatched` reads it.
- **Only a value read off a call's result is the body.** `bodyPathOf` takes a value whose chain starts at a call and goes through a body accessor right away: the last part of the call's name (`res.json()`) or the first member read off what it returned (axios's `.data`). A parameter such as `props.data` is not the response. A helper the caller handed the response to is read in the caller's terms, with the caller's variable at the start of the chain, so its reads count the same way.
- **Status-code filtering happens upstream.** `coverage/responseMatch.ts` produces the (provider, consumer, status) tuples, and the body checks work on tuples that are already filtered. The body code never extracts the status again.
- **A key the extract couldn't settle is found in the summary as extracted.** `unsettledKeys` says which definition each key is in, and a spelled-out body doesn't say which definition a record came from. `asExtracted` gives back the summary `summaryWithDefinitionsInlined` started from, and the walk follows the cited path through its refs. A step that makes a new summary from a spelled-out one, as `checkPair` does when it takes out the nulls a document leaves unstated, passes the result through `keepingExtracted`. Without it, the walk reads the spelled-out body and takes every record for one the handler wrote. A finding about a key the record has gets what didn't settle about that key. A finding that the record leaves a key out gets every entry about a key's name, since the missing key may be one of those under another name. An entry about whether a key is sent, or about its value's type, doesn't change which keys the record has, and an absent key never gets one.
- **Null bodies are skipped without a finding.** A provider transition with `output.body === null` (no body extracted) never enters the comparison. The checker treats it as having no body to compare against, and does not report a mismatch.

## Sibling modules

- `coverage/responseMatch.ts` produces the (provider, consumer, status) tuples the body checks consume.
- `contract/contractConsistency.ts` uses `bodyShapesMatch` to compare a provider's actual body against its declared contract.
- `consumer/consumerContract.ts` uses `analyzeConsumerFields` to check which of the declared schema fields the consumer depends on.
