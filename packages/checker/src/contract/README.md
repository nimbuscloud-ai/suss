# contract/

This module runs the contract-level checks. They compare a provider's implementation with its own declared contract, check that consumers cover the declared statuses, compare an extracted handler with a separate document for the same route, and check that contracts from several sources agree.

## Place in the pipeline

`checkAll()` runs these after pairing. Each check works on a different kind of input:

- **Consistency**: one provider's transitions against its own declared contract (does the implementation match what's documented?).
- **Implementation**: an extracted handler against the document (`suss contract --from openapi`) that describes the same route. The document is a provider too, so pairing never puts the two together. This pass groups them by boundary key and records each pair it compares, so the run counts as a comparison and neither side is listed as unmatched.
- **Completeness**: operations a document declares that no extracted handler implements. Each document is judged on its own, and only once the code serves one of its operations. A document that nothing serves or calls goes in `unchecked.contracts`, since it may be the contract of a service the code calls in a way suss does not read.
- **Agreement**: N sources describing the same boundary, compared with each other (do the OpenAPI spec and the AppSync schema agree on the response shape?).

All of them take summaries, their declared contracts (parsed from `metadata.http.declaredContract`), and provider gaps (mismatches already caught upstream). They emit `providerContractViolation`, `consumerContractViolation`, `contractOperationUnimplemented` and `contractDisagreement` findings.

## Key files

- `declaredContract.ts:readDeclaredContract` parses the declared contract out of a summary's metadata.
- `declaredContract.ts:statusAccessorsFor` / `bodyAccessorsFor` return the property names the consumer uses to read response fields. When the metadata is missing, they fall back to `["status", "statusCode"]` and `["body"]`, which covers hand-written and older summaries.
- `contractConsistency.ts:checkContractConsistency` compares a provider's transitions with its declared schema.
- `contractImplementation.ts:checkContractImplementation` compares a handler that has no contract of its own with a document at the same boundary. A status the handler produces that the document leaves out is an error. A status the document declares that no path produces is a warning. A declared 5XX is left alone, because the framework usually produces those. Bodies go through the same comparison as consistency. When two functions serve the operation's route, such as two API versions, an operation named after one of them (`OrdersController_2024_06_11_getOrder`, the way a generator writes it) is compared with that one. Otherwise each is compared, and only a finding every one of them shows is reported, since it is true whichever one the document describes.
- `contractCompleteness.ts:checkContractCompleteness` reports declared operations no handler implements, grouping them by the document they came from (`location.file`).
- `operationMatch.ts:handlersServing` decides which handlers serve each operation, for both of the checks above. An operation meets a route of the same shape whatever each side calls the parameter. Where the parameter names disagree and the code serves the document's other methods for that path only at a longer path below the route, the route describes a different resource and does not count: a document's `GET /relations/{id}` is not served by `GET /relations/:collection` when the code reads one relation at `/relations/:collection/:field`.
- `contractAgreement.ts:checkContractAgreement` checks that the contracts from N sources agree on status sets and body shapes for the same boundary.

## Ranges and `default`

A contract may declare a response for a class of statuses instead of one code. OpenAPI's `4XX` comes through as an entry in `responseRanges`, and `default` as `defaultResponse`. A range promises some status between its ends without saying which, so the checks read it in two directions:

- A consumer status inside a declared range counts as declared. `contractDeclaresStatus` is the one place that decides membership. A contract with a `defaultResponse` declares every status, because `default` covers everything the other entries leave out.
- A declared range counts as handled when the consumer handles any member, for example with a branch on 404, a `!res.ok` guard, or a default branch for a 2XX range. When no member is handled, the check reports it once as one unhandled response, and does not report each member.
- Agreement reads a range the same way: a source declaring `4XX` agrees with another source's `404`. A range is a weaker statement about the same status, so only literal statuses can disagree.

The consumer is never asked to cover the `default` bucket itself, because it has no concrete status to state an outcome about.

## Gotchas

- **Provenance decides whether a contract is compared with its own implementation.** A contract marked `derived` came from the same source as the implementation, for example an OpenAPI stub generated from the same TS code. Comparing the two would prove nothing, so the check skips them. Only `independent` contracts, which are separate documents, get checked.
- **A status-set disagreement is a warning.** When source A declares `{200, 404}` and source B declares `{200, 500}`, the check flags that as `contractDisagreement`. The two sources attribute different sets to the boundary, and merging them into one union would hide that.
- **Body absence is NOT disagreement.** When one source declares a status without a body and another declares the same status with a body, the two are consistent: one leaves the body out and the other spells it out. Disagreement only fires when both declare a body for the same status and the two shapes differ.
- **Where suss read a handler only in part, a finding about it is low confidence.** `partlyRead.ts` decides this and gives the reason, and the finding keeps its own severity. A status or a body on a path gated by state some other code set (a field middleware put on the request, `res.locals`) happens only on the routes that set it, so calling it undeclared or mismatched is low confidence. So is a status composition marked `catchUncertain`, since the run could not tell whether a handler catches the throw behind it: an error handler that added the status, or a `try` around the raise or the call that leads to it. A status behind an opaque condition is reported at high confidence, because suss cannot say when that path runs but the code can still reach it. A middleware or filter that suss read and composed into the route counts like the handler's own code. A declared status of any class called "not produced" is low confidence when one of the handler's statuses could not be read, or when no pack terminal matched part of what it produces. A declared redirect or failure called "not produced" is low confidence when a wrapper in front of the handler was not fully read, since a filter that stops a request does not send a success. An error handler registered for some exception classes counts only on a route where composition added its outcomes, which is where some path throws one it may catch. A declared 4xx called "not produced" is low confidence when the handler throws something no error handler on the route surely catches, since the framework turns that throw into a status. A throw an error handler surely catches is marked `caught` by composition, and the handler's response is beside it, so it counts as read. A wrapper was not fully read when the run has no summary for it, when no pack terminal matched part of it, when one of its statuses could not be read, or when it makes a call the walk could not follow, since a filter often responds through a helper. A call whose result the filter uses as a value (`user = current_user`) does not count, because a call that hands back a value is not where the filter responds. Neither does the call it hands the request on through, its `delegate`, since the route's own handler runs there: a wrapper factory's closure calls the handler it was given, which the run cannot settle to one function when many routes use the factory. In the handler itself, a call into a dependency the walk could not follow does not count, since the dependency does not send the response.
- **A unit suss could not read is judged at low confidence.** A handler whose read threw, with no transitions and an `unreadOutcome` gap, gets each status its document declares called "not produced", marked low because suss read nothing of it. A consumer with an `unreadOutcome` gap is told it leaves a status unhandled, in the coverage check and against a declared contract, marked low, since the part suss did not read may be where it handles that status.
- **One finding per status.** When several paths send a status the document leaves out, such as two filters that each refuse with 403, the handler gets one finding. `provider.transitionIds` lists every path, and a `.sussignore` rule naming any one of them matches the finding. A local suss left unresolved still counts as read, because it is usually what the handler looked up, and the branch on it is one the handler decides.
- **Response accessors fall back to convention.** When the metadata doesn't specify accessors, the check assumes `status` / `statusCode` for the status and `body` for the body. That keeps older summaries and hand-written ones working.

## Sibling modules

- `body/bodyMatch.ts` provides `bodyShapesMatch`, which the body-shape disagreement check uses.
- `coverage/responseMatch.ts` extracts literal status codes from transitions.
- `pairing/pairing.ts` provides `boundaryKey`, which groups sources by boundary so that agreement compares like with like.
