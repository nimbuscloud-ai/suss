# consumer/

These checks compare what a consumer does with what the provider produces and with the declared contract.

## Place in the pipeline

`checkAll()` runs two independent checks here:

1. **Satisfaction**: every status the consumer expects (from predicates like `if (res.status === 404)`) is one the provider can produce.
2. **Contract conformance**: every field the consumer expects matches the declared contract as well as the provider's actual behavior.

Both take paired (provider, consumer) summaries. They emit findings when a consumer branch is unreachable or when the consumer reads a field the contract does not declare.

## Key files

- `consumerContract.ts:checkConsumerContract` compares what the consumer expects of the body with the declared contract. It skips pairs where the contract is null.
- `consumerSatisfaction.ts:checkConsumerSatisfaction` checks that the provider produces every status the consumer expects.

## Gotchas

- **Default branches absorb 2xx.** A consumer with an `isDefault` transition counts as covering all 2xx statuses, including ones it never tests explicitly. Without this the checker would raise a false `deadConsumerBranch` finding on `if (res.status === 200) ... else { /* default handles 201, 204, etc. */ }`.
- **A read is checked against the statuses its branch runs on.** `checkConsumerContract` takes the statuses a branch's guards mention and keeps the ones `branchRunsOnStatus` in `coverage/statusRanges.ts` says the branch runs on, so the code after `if (res.status === 404) return` is compared with the 2xx bodies and not the 404 one.
- **Status accessors depend on the consumer.** Some consumers use `.statusCode`, others use `.status`. Pairing reads `statusAccessorsFor(consumer)` from the declared contract metadata, and an equality check on one of those property names counts as a status guard.
- **A status that only a shared function tests makes no dead branch.** `statusesConsumerTests` in `coverage/responseMatch.ts` leaves out the conditions that `metadata.wrappers.tested` lists on the path. Another caller can be what the function's test is for, and no summary says that its list of callers is complete. Coverage still counts the test, because the function handles the status for every caller.
- **A provider status suss could not read makes every dead branch low confidence.** The provider may send the status the branch tests from there. The finding is still a `deadConsumerBranch` at its own severity, and it gives that reason.
- **A provider read only in part has statuses no path shows.** A `deadConsumerBranch` on a status the provider may send from a part suss did not read is low confidence. `statusesSentUnread` in `contract/partlyRead.ts` decides which statuses those are and gives the reason, the same way it does for a handler judged against its document. A wrapper suss couldn't read puts every redirect and failure in doubt, so a dead branch on 401 is low confidence and one on 204 is high. A status that a library's wrapper may send by its pack's list, such as the 400 from `express.json()`, counts as one the provider sends, and a branch on it is never dead. `checkAll` passes the run's summaries so a wrapper suss read counts as read. `checkPair` called on its own has none, so it counts every wrapper as unread.
- **A hook suss didn't read counts the same way.** When a gap on the provider has `mayRespond`, a dead branch on a status from 300 up is low confidence, and the reason gives the call suss couldn't follow.
- **A branch on a 5xx is never dead.** Any server can fail, so a client that handles a 500 is right whether or not a path of the provider shows one.
- **`consumerContract` reads the consumer's own accessors.** It unwraps body fields with `bodyAccessorsFor(consumer)` and ignores the provider's accessors. The IR records how the consumer reaches into the body, and that record is the ground truth for what the consumer reads.
- **Unions are narrowed per branch.** A declared `oneOf` or union body is narrowed by each branch's guards. A field no variant has gets a high-confidence warning. A field only some variants have is covered when the guards leave only variants that have it, and otherwise gets a low-confidence warning, since the branch may read it before the guard. A field a guard tests anywhere in the consumer, as `body.url` in `if (body.url)` or `body.parent` in `body.parent != null`, isn't reported on the arm where the test fails.

## Sibling modules

- `body/bodyCompatibility.ts` provides `analyzeConsumerFields`, which `consumerContract` calls to compare field sets.
- `coverage/responseMatch.ts` supplies status-code extraction and the `statusAccessorsFor` helper.
- `contract/declaredContract.ts` supplies the declared contract and the accessor metadata.
