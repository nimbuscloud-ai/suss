# coverage/

Three checks run here. They look at the same paired summaries and ask different questions.

`checkProviderCoverage` asks whether consumer branches handle every status the provider can produce. That includes sub-cases where the provider distinguishes outcomes within the same status code. A status that nothing covers is a smell and may not be a defect, so the check reports it at warning.

`checkResponseMisread` asks whether a consumer path would misread a response the provider sends. Three things must be true: the path runs on the response, it reads a field the response's body does not have, and nothing on the path tells that response apart from one that does have the field. A finding like that identifies both the input and the wrong result, so the check reports it at error.

`checkNullableReads` asks whether a consumer path reads a field off a body, or an object inside it, that the provider allows to be null. That read throws on the null. A branch's conditions don't say whether a read came before or after them, so the check reports every finding at error with low confidence and the reason.

## Place in the pipeline

`checkAll()` runs all three after pairing, over paired (provider, consumer) summaries.

They emit `unhandledProviderCase`, `misreadProviderResponse` and `lowConfidence` findings.

## Key files

- `providerCoverage.ts:checkProviderCoverage` is the coverage entry point. It analyzes sub-cases when several provider branches share a status code.
- `responseMisread.ts:checkResponseMisread` is the misread entry point.
- `defaultAlwaysUsed.ts:defaultsAlwaysUsed` adds the misread check's warning for a default that no response ever replaces.
- `nullableReads.ts:checkNullableReads` is the entry point for reads off a null.
- `sentResponses.ts:responsesOnBranch` says which of the provider's responses a consumer branch runs on. The misread and nullable read checks both use it.
- `rejoinedPaths.ts:branchesToRead` gives the consumer branches a check on reads looks at, with each arm of a closing `if`/`else` in place of the path the arms rejoin into.
- `unsentFields.ts:withoutField` says what a consumer's branches do when a response leaves a field out: they never read it, cope without it, take it without a test, or read a member off it. Semantic bridging uses it.
- `responseMatch.ts:extractResponseStatus` pulls a literal status code out of a transition's response output.
- `responseMatch.ts:consumerExpectedStatuses` collects literal status numbers from consumer predicates.
- `responseMatch.ts:refLooksLikeStatus` is the heuristic for whether a ValueRef points at something that looks like a status property.
- `statusRanges.ts:branchHandlesStatus` returns whether one consumer branch handles a status, either by the number or by a range.
- `contentDiscrimination.ts:consumerDiscriminatesByContent` returns whether the consumer tells a status apart by a body field instead of by the status code.
- `contentDiscrimination.ts:bodyFieldsConsumerTests` collects the body fields the consumer's guards test anywhere. The misread check treats those as discriminators and does not count them as reads.
- `responseConditions.ts:responseReadOf` says whether a consumer's condition may read the response: it reads it, it can't, or suss can't tell.

## What counts as covering a status

`providerCoverage.ts:coverageOf` is the one place that decides this. Six things count.

- **A branch admits the status.** Its guard compares against that number (`res.status === 404`), or it is a range that includes it (`!res.ok`). `statusRanges.ts` handles this part.
- **A fall-through covers the 2xx class.** A consumer branch with no guard on the status is the success path, so it covers 2xx and nothing else. That includes a branch whose guards test something else, such as whether a token exists before the request goes out, because a 200 reaches it all the same. Letting it cover every status would be wrong on exactly the code this check exists to find. dub's `handleBanLink` fires a `DELETE` inside `toast.promise`, never reads the response, and comes out as one unguarded branch. If the fall-through covered the whole space, the check would call its 404 handled.
- **A guard on a body field that only the failing status returns.** `if (res.error) toast.error(res.error)` after `.then((r) => r.json())` handles the 404 that comes back as `{ error }`, because a 200 from the same provider has no `error` on it. The field has to be one that no 2xx body includes. A field that both kinds of response return does not tell them apart, and counting it would swallow the finding above.
- **An arm written for a field only a success can make truthy.** `if (data.exists) { setLogo(data.url) } else { log("no favicon") }` handles a 400 that comes back as `{ error }`, because `data.exists` is undefined there and the `else` runs. It handles a 500 that sends `exists: false` the same way. It counts only when four things are true. A 2xx body sends the field. Every body sent with the failing status is a closed record without the field, or sends it as `false`, `0`, `""` or null. A body that may be null counts by its object. The field is read straight off the body accessor, as `response.json` then `exists`. And the arm does something under that test: it throws, or an effect on it runs only when the field is falsy. `if (data.exists) { ... }` with no `else` has a path for the falsy case too, but the code does nothing on it, so a 400 there is still reported. The arm may not test another body field, and a status guard on it has to admit the status.
- **A client that throws.** axios and ky reject on a non-2xx, so the caller never sees a response to guard on. Every failure reaches its `catch`, or leaves the function for a caller this pair does not include, and neither path drops the status in a branch written for a success. `fetch` returns the response instead, so a `catch` there covers nothing. The pack declares which kind of client it is in `metadata.http.failureDelivery`.
- **A client that returns its response.** The adapter sets `metadata.http.handsResponseToCaller` when a path of the unit returns what its request produced: the call itself, `await` of it, a local the call was written into, or an arm of a conditional that is one of those. In TypeScript a copy of the result with only the body written over, `{ ...result, data }`, counts too, for a library whose pack says its result is a plain object. A generated SDK function is the common case, `return client.get({ url: "/items" })`. Its caller handles the status, and the pair does not include that caller. The contract check asks `coverageOf` too, so it leaves the same unit alone.

Two kinds of consumer are left out before any of that is asked.

- **A consumer that returns the response.** `setup() { return fetch(url) }` hands the response to its own caller, and that caller handles the status. The pair does not include the caller, so coverage reports nothing for it. `metadata.http.handsResponseToCaller` decides this when the adapter set it. Otherwise the return type decides: `Response`, or a generic such as `AxiosResponse<User>`, alone or inside a record or a union. A body type such as `UserResponse` does not count. The type is not there to read when the library is not installed, and hey-api calls its result type `RequestResult`, which is why the adapter's reading comes first.
- **Sub-cases on a consumer that never looks at the response.** When the provider returns one status in several situations, the check asks whether the consumer tells them apart. A consumer with no read of the body and no guard on the status cannot, and has no reason to, so it is not asked. Its unhandled statuses are still reported.

A status the framework sends because a value in the path didn't fit the route's type is reported at low confidence. `metadata.refusedInputs` on the provider's transition lists the parts of the request that can cause the status, and the finding is lowered when the path is the only one. An `unread` entry, for something suss couldn't read, doesn't count against that, because reading less of the code must never make a finding surer. Most clients fill a path with an id the service gave them, and the check doesn't compare its type with the route's. A body can be wrong in many ways that both sides' types don't show, so a refused body stays at high confidence.

## Which conditions can tell sub-cases apart

A consumer can tell one status's situations apart only by what came back, so only its conditions that may read the response count. `responseConditions.ts` follows each value a condition tests back to where it starts.

| The value starts at | Answer |
|---|---|
| a call that crosses a boundary, such as `fetch` | reads the response |
| a value one of the consumer's status or success tests reads, such as the `res` of `.then((res) => ...)` | reads the response |
| anything read through one of the client's body accessors, such as `res.json`, which the adapter writes as a dependency of that name | reads the response |
| an input no status test reads, such as a prop or an argument, state, or a literal | can't read it |
| another call's result, such as `useRef(...)` or `parse(res)`, an unresolved value, or a condition with no value to follow | can't tell |

One value that reads the response makes the whole condition read it. Otherwise one that suss can't tell about leaves the condition unsure. A call's result is unsure because the summary doesn't record what the call was given, so `parse(res)` and `useRef(null)` look the same.

Conditions that can't read the response drop out. When none are left, the consumer treats every situation the same, and each one gets its finding. When only unsure ones are left, the findings come out marked low, with a reason that says which value suss couldn't place. When any condition reads the response, the provider's conditions are compared with the consumer's, as the gotcha on one-sided discrimination below describes.

## What counts as a misread

`checkResponseMisread` fires when three things line up on one consumer path: the path runs on a response, the path reads a field, and the response's body provably has no such field. Each of the three is kept narrow on purpose. A finding kind at error severity is only useful if it stays precise on the measured corpus.

- **Which responses a path runs on.** A status guard or a range admits its statuses, read by `branchRunsOnStatus` in `statusRanges.ts` the way round the guard is written. The consumer contract check reads a branch the same way. Coverage counts a status a guard mentions whichever way round the guard tests it, which is right for "does this consumer handle 404" and wrong for "does this path run on a 200". The `else` of `if (res.status === 200)` never runs on a 200, and neither does the code after `if (res.ok) return`. Read the coverage way, a read of `error` on either path was judged against the 200 body whenever the provider's failure bodies came from a handler suss could not read. A fall-through path with no range guard runs on the 2xx class. One with a range guard, such as the code after `if (res.ok) return`, runs on what the range admits. Every equality test on a path also keeps a status off it, so the code after `if (res.status === 202) return` never runs on a 202. The code after `if (res.status === 404) return` runs on the 2xx class: a 422 gets there too, and the coverage check reports that as a status nobody handled. When the client throws for a failure, as axios does, a failure only gets onto a path in a `catch`. A branch whose guard requires a body field to be truthy, or equal to something, never runs on a response whose body cannot supply that field.
- **Which reads count.** The reads are the fields on a transition's `expectedInput`, past the client's body accessor, minus every field any of the consumer's guards test. A tested field is a discriminator. `if (res.error)` reads `error` to recognise the failure body, and getting undefined on the 200 is the result the code wants. The exclusion applies across the whole consumer, because the extractor attributes a read inside a callback to every path through it, so a guarded read shows up on the fall-through's `expectedInput` too. dub's `refresh-domain.tsx` is the case this protects: it was the corpus's one false error before this check existed. For the same reason, fields that a failure body uses to mark its case are removed from claims about a 2xx, whether or not a guard tests them.
- **A field the consumer can do without isn't a read that counts.** The adapters store `body.message ?? "failed"` as an optional field, and `body.message ?? body.error` as two optional fields with the pair under `requiredAnyOf`. `neededKeys` in `@suss/behavioral-ir` turns a record of reads into the sets of keys the consumer needs one of, and a set is a misread only when the body has none of them. An object read off with `?.` whose fields are all optional isn't needed either, and one read without it is, since `body.error.message ?? "failed"` throws where there's no `error`.
- **A field the consumer tests first isn't one it needs.** After `if (body.error)`, a read of `body.error.message` only runs on a response that has an error. So the adapters store `error` as an optional object, and `readsNeeded` compares its fields with the responses that have the object and with no others. A server that sends `{ error: { code } }` gets the finding for `message`, and one that sends `{ message }` doesn't.
- **A field the consumer only hands on is judged against every response.** A Go client that returns its decoded struct may never read a field of it, and its caller may read any of them. The adapter lists those fields under `handedOn`. One that no response has is still reported, since that's how a renamed field shows up in most Go clients, and it's low confidence because the read is out of sight. One that another response has stays quiet, because a single struct for the result and the error has fields that each response leaves out. `checkNullableReads` skips them, since handing an object on reads nothing off it.
- **A default that is always used is a warning.** `const { items = [] } = await res.json()` works after the provider renames `items`, and always shows an empty list. `defaultsAlwaysUsed` reports a default from `readsWithDefault` when the path runs on a 2xx and no response includes any of the fields before the default. It needs to have read every body. So it stays quiet when a return went unread, when a wrapper in front of the route may send more, when a 2xx or a status suss couldn't read has no body on record, and when a throw reaches the framework, which then writes the body. A failure path gets no warning, because one error reader usually serves many routes. A field any guard tests doesn't count here either, so `if (body.items)` and `body.items ? body.items : []` stay quiet.
- **A closing `if`/`else` is read arm by arm.** After an `if`/`else` that ends the function, the extractor keeps each arm as a path and adds the path they rejoin into. That path has neither arm's test and takes both arms' reads. `branchesToRead` in `rejoinedPaths.ts` drops it when its arms are there beside it, ending at the same place with its conditions and more, so each arm is judged under its own test. An arm whose own tests say nothing about the status runs on what the rejoined path runs on. The misread, nullable read, contract and body checks all read branches this way. A rejoin earlier in the function leaves no arms behind. In `if (item.kind === "link") { label = item.url } else { label = item.name } return label;` the return reads both fields under neither test, so a field only some variants have is reported at low confidence.
- **When absence is proven.** A closed record without the field proves it. A record with spreads, a dictionary, an array, a scalar or an opaque shape proves nothing, since an array or a scalar has members of its own such as `length`. A union lacks the field only when every variant does, apart from a null variant. That is decided against the whole body, because a branch's guards don't say whether a read came before them. A field only some variants have is reported at low confidence, unless the branch's guards leave only variants that have it. When the provider returns one status with several bodies, every one of them has to lack the field. If one includes it, the read is only speculative, and the untested-discriminator warning in `semanticBridging` already covers that case.
- **What a wrapper in front of the route sends.** Composition adds a wrapper's responses to the route, so a field that only the middleware's 401 includes is found there. When suss couldn't follow the project's own wrapper to a function, or some of its responses went unread, a field on a failure that no response includes may come from there. The check then leaves an info `lowConfidence` note that says which wrapper, and no error. A wrapper from a library doesn't do this, since most of them never send a response, and an error would then never be reported on a route behind one. A misread on responses that are all low confidence, such as those of a wrapper that may not run for the route, is reported at low confidence.

The provider's responses are its extracted transitions. In a pair against an OpenAPI or ts-rest document, the document's summary contains the declared responses as transitions, so a declared body is compared the same way an extracted one is. A response declared as a range is one response that may arrive with any status in the range. A branch on 404 runs on a declared `4XX`. The absence proof takes in every response the same status may arrive with, so a declared `404` and a declared `4XX` both count. Overlapping declarations are claimed once, under the most specific label. This check does not read an independent `declaredContract` on an extracted provider, on purpose. The implementation may send more than it declared, so a read beyond the declaration gets `checkConsumerContract`'s warning and is not a misread.

## Reads off a null

`checkNullableReads` reports a read off a body or nested object that the provider allows to be null, when it's stated. A null a 3.0 document leaves unstated doesn't count. It runs on the same responses the misread check does, and it leaves three kinds of read alone.

- **The branch's guards rule the null out.** `if (body.courier)`, `body.courier != null` and `body.courier !== null` all do. `body.courier !== undefined` doesn't, since a null gets past it.
- **Every read of the value uses `?.`, or comes after a test that rules the null out.** The adapters record both as `nullSafe` on the record of reads. `body?.courier.name` still throws when the courier is null.
- **A read of the value itself.** `return body.courier` reads nothing off a null.

A condition such as `if (body.courier && body.courier.name)` reads `name` right after checking the courier. That read is safe, and the same read after the condition isn't. The branch's reads don't say which one it was, so the finding is still reported, with a reason that says so.

## Status ranges

`if (!res.ok) { toast.error(...); return }` handles every non-2xx status. The extractor records `res.ok` as `status >= 200 && status <= 299`. A check that reads only `status === N` sees a consumer that handles nothing, and reports every status the provider can send. Over the public corpora, that one pattern produced 23 of the 68 error-severity `unhandledProviderCase` findings measured, and all 23 were false.

`statusRanges.ts` describes a branch as a set of status codes and combines predicates as sets: `and` intersects, `or` unions, and a negation complements. Complementing needs both ends of the space, so the set is bounded at 100 and 599.

Two rules keep this from covering more than it should:

- **A predicate that says nothing about the status gives null.** A null stays out of the intersection and does not count as "any status". Otherwise a consumer with no status check at all (`.then((r) => r.json())`, then a branch on a body field) would admit every status, and no finding could ever fire.
- **An `or` with any null operand is null as a whole.** That operand can be true for any status, so the union cannot be trusted. Coverage is the exception, through `countsPartOfOr`: the arm of `if (!res.ok || isStale(item))` does run on every failure, so the consumer handles them, and only which other statuses the arm gets is unknown.

Comparisons against a single number stay with `consumerExpectedStatuses`, which reads them without regard to polarity, as it always has.

The provider can declare a range too. An OpenAPI response coded `4XX` reaches the checker as a transition with no status literal and with the range under `metadata.http.statusRange` (`responseMatch.ts:extractResponseStatusRange` reads it). Such a transition is one declared response that may arrive with any status in the range, so the coverage question is asked once for the whole range. The range is covered when any member is covered, for example by a branch on 404, a `!res.ok` guard, a catch on a throwing client, or a guard on a field only the range's body returns. An uncovered range gets one finding, and its members do not get one each. `contentDiscrimination.ts` reads the same range form, so a `2XX` body's fields count as success fields and a `4XX` body's fields can discriminate any status from 400 to 499.

An OpenAPI `default` response comes through as an `isDefault` transition with no status literal (`responseMatch.ts:isCatchAllResponse`). It covers every status the other transitions leave out, so `deadConsumerBranch` never fires against a provider that has one. The coverage pass does not ask the consumer to cover the default bucket, because there is no concrete status to state an outcome about.

Two questions come up about a path and a status, and each has its own function. `canArrive` says whether a response with the status can get onto the path, and it reads every test. `guardsForBranch` says how to read the tests when asking whether the consumer handled the status.

For the second question, the range algebra complements an equality only on a path the consumer wrote for the statuses that are left. `StatusGuards.readsEquality` decides that. The `else` of `if (res.status === 404)` runs on every other status, so complementing the guard gives what that arm covers. With no `else`, `transition.isDefault` marks the code after the guard as a fall-through:

```ts
if (res.status === 404) {
  return null;
}
return (await res.json()).title; // a 422 gets here, and the consumer never thought of it

if (res.status === 200) {
  return (await res.json()).title;
}
throw new Error("failed"); // only a failure gets here
```

Complementing the first would call the 422 handled by code that doesn't mention it. The second is written for failures, and `isWrittenForFailures` says so in three cases:

- The path throws.
- The guards in front of it took every success the provider sends. suss has to have read all of the provider's statuses for this one.
- The guards took one success, and the path then leaves the body alone. `if (res.status === 200) { ... } return null` handles the 404 even when the provider also sends a 204. `usesBody` decides what leaving it alone means. A client that reads the body once before its first test and then returns a fixed value counts as leaving it alone, so one that passes the body to another function and then returns `true` isn't reported.

After `if (res.status === 202) return null`, a path that goes on to read `title` was written for the 200, so the 404 stays reported.

The arms of a closing `if (verbose) { log(); }` are paths of their own and aren't marked as a fall-through, so `branchesForStatus` marks them. Otherwise they would count as handling every status that an earlier test left over. It leaves an arm alone when its test may read the response, as `if (isFailure(res))` may, because that can be where the consumer handles a failure.

`consumerExpectedStatuses` also settles a second question: which statuses does the consumer *name*. `deadConsumerBranch` asks it, and so does the contract check's "consumer expects a status the contract does not declare". A range must not feed those, because `if (res.ok)` does not mean the consumer expects 203.

## Gotchas

- **Literal values only.** Status comparisons run on literal numeric values. Variables, function calls, and expressions emit `lowConfidence` instead of an error, because the checker can't prove a branch is unreachable without knowing the runtime value.
- **Sub-case discrimination is one-sided.** Provider conditions describe server-side state, and consumer conditions describe response fields. The check does not compare the two for equivalence, since flagging content mismatches is the body checker's job. A sub-case finding fires when the provider has several branches for one status and the consumer has a single catch-all for that status, or branches that split only on conditions that can't read the response, which means the consumer ignored the distinction.
- **Default branches absorb 2xx without a finding.** The check treats a consumer with an `isDefault` transition as covering all 2xx statuses. Unusual cases, such as a provider returning 207 Multi-Status, also come out covered when the default is there.
- **Predicate matching has three states.** `predicatesMatch` returns `match` / `nomatch` / `unknown`. An `unknown` result, from an opaque or unresolved predicate, turns into `lowConfidence` and does not commit in either direction.
- **A finding about an outcome the provider may never send is low confidence.** That can be an outcome composition marked low, such as a middleware's 401 when suss couldn't read whether the middleware is registered before the route. The same goes for an error handler's status marked `catchUncertain`, because the run could not tell whether that handler catches the throw. A consumer that leaves the status unhandled still gets an `unhandledProviderCase`, marked low with that reason. `lowWhereNeverSent` in `partlyRead.ts` does this for every check that cites one of the provider's outcomes, `lowWhereNeverReceived` does it for this one, and the finding stays high when suss is sure of another outcome that shows the same thing.
- **A consumer read only in part is judged at low confidence.** The part suss did not read may be where it handles the status, so every finding the coverage check makes about that consumer is marked low.

## Sibling modules

- `contract/declaredContract.ts` supplies the status-accessor and success-accessor names used to read consumer predicates.
- `pairing/pairing.ts` supplies the SummaryPair tuples coverage runs against.
- `body/bodyCompatibility.ts` runs after coverage on the same status-grouped tuples, and reads `failureOnlyBodyFields` from here. When a consumer's unguarded branch reads `error`, it is reading for the failure case, so that field comes off the shape before the 200 body is compared against it.
