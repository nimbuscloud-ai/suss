# terminals/

This layer matches subtrees of a function body against the terminal patterns a pack declares. From each match it extracts the parts of the response: status code, body, exception type and message.

## Place in the pipeline

It runs once per discovered unit, after discovery and before assembly. It receives the unit's `func` and the pack's `TerminalPattern[]`, and returns one `RawTerminal` per statement that matched a terminal pattern. Assembly uses these to build the unit's `transitions`, one per output branch.

## Key files

- `index.ts:findTerminals` is the orchestrator. It walks descendants with `forEachDescendant` and tries each pattern in order, and the first match wins. It does not descend into nested function bodies, because those get their terminals through their own units.
- `index.ts:functionMayFallThrough` detects an implicit fall-through at the end of a function body, where the last statement is not a return or throw.
- `index.ts:makeFallthroughTerminal` builds the implicit-return terminal when it detects a fall-through and the pack opted into `functionFallthrough`.
- `returns.ts:tryMatchReturnShape` matches `return { status, body }` patterns, the response-object terminal.
- `argumentCall.ts:tryMatchParameterArgumentCall` matches a call that passes the response object to a library function that sends through it, `pipeline(file, res)` or `file.pipe(res)`.
- `propertyWrite.ts:tryMatchParameterPropertyWrite` matches a response sent by assigning to a property of the response object, Koa's `ctx.body = order`. The walk visits assignments only for a pack that declares this match.
- `unreadSendSites.ts:findUnreadSendSites` finds the statements a pack lists in `unreadSends`, such as Fastify's `return reply`.
- `throws.ts:tryMatchThrowExpression` matches `throw new Error(...)` patterns. It extracts the constructor name, and the first string-literal argument as the message. It also reads the statuses the thrown value sets, as "The status a thrown error sets" describes.
- `throwingCall.ts:tryMatchThrowingCall` matches a call to a library function that throws, such as Next.js's `notFound()`. The call is the terminal, and assembly gives the path engine each such call as an ending, so the path stops there and a `catch` around it applies.
- `returnedDecision.ts:tryMatchReturnedDecision` matches a return whose value lets a request go on or turns it away, as a NestJS guard's does. `truthsOf` in `values/truths.ts` says which of the two the value can be, and the return gives a terminal for each.
- `errorStatus.ts:statusFromError` reads a status an error handler sends off the error it was handed, `err.status || 500`.
- `jsonContentType.ts:setsJsonContentTypeInBody` detects response `Content-Type` headers set to a JSON media type and clears text-only response body shapes, since the fields of pre-serialized JSON text are not visible in `string`.
- `extract.ts` contains field-extraction helpers that the per-pattern matchers share, such as the status code from a constructor name or the body from a property name.

## Gotchas

- **Arrows with an expression body get a second chance.** `forEachDescendant` walks the body's children but doesn't visit the body itself. For an arrow with an expression body (`() => expr`), the expression IS the implicit return. So if the descendant walk found nothing, the outer arrow is checked again against the `returnStatement` / `jsxReturn` matchers as a fallback.
- **The first match wins.** A pack author chooses which pattern wins through the order of `pack.terminals`. A pattern that is structurally a superset of another should come AFTER it, so the more specific match fires first.
- **Status-code extraction tries sources in order.** It tries `statusCode.from = constructor` (look up the constructor name in a `codes` map), then `statusCode.from = property` (read a named property), then `defaultStatusCode` from the extraction config, and then gives null. Each pattern declares its own preference.
- **The evaluator reads a status value.** `res.status(code)` and `{ status: code }` go through `@suss/values` with the resolution store, so a constant reached through a chain of names and files comes back as its number. A value that does not settle to one number is reported as `dynamic` with its source text. A status written as a choice (`created ? ACCEPTED : OK`) is still found structurally in `statusBranches.ts`, and the evaluator reads only its arms, because the value domain does not model the condition's syntax.
- **Thrown-message extraction goes by position but is lenient.** The first string-literal argument wins wherever it is. That handles `Error(message)`, `Error(code, message)`, and template-literal forms.
- **Each pack opts into `functionFallthrough`.** HTTP handlers should NOT use it, because a missing return is an actual bug there. React event handlers and `useEffect` bodies SHOULD use it, since they implicitly return undefined. The pack opts in per unit through `subUnits` declarations.
- **A terminal built from a call is not also an effect.** Every call in the body becomes an invocation effect. Assembly drops the calls that are a terminal node or a link in its receiver chain, such as `res.status(404)` inside `res.status(404).json(body)`. The comparison is by node, so a call on the same line as a terminal, or written as its argument, keeps its effect.
- **Method-chain matching unwinds from the outside in.** `parameterMethodCall` matches `res.status(200).json(body)` by walking the call chain from the outermost call inward, and checks that the chain root is the parameter at the right position. Walking the other way would miss nested chains.

## The status a thrown error sets

Express sends the `status` or `statusCode` of an error nothing handles, and an error middleware often sends it too:

```ts
class HttpError extends Error {
  constructor(public status: number) { super(); }
}
class NotFound extends HttpError {
  constructor() { super(404); }
}

throw new NotFound();
throw Object.assign(new Error("gone"), { status: 410 });
throw { status: 400, message: "bad" };

const e = new Error("gone");
e.status = 410;
throw e;

app.use((err, req, res, next) => {
  res.status(err.status || 500).json({ error: err.message });
});
```

The throw matcher reads each field the thrown value sets to a whole number from 100 to 599, through `resolve/thrownStatuses.ts`, and puts them on the terminal as `statusFields`. It reads an object literal, `Object.assign` onto a new error, a `const` set to either, and a project class: its base classes first with the arguments `super` passes, then its parameter properties, its field initializers and its writes to `this` in the constructor. When the code writes a field on the `const` before throwing it, the value evaluator reads the value at the throw. It knows that `new Error()` and the language's other error classes make an object with no fields yet, so `e.status = 410` lands on it. A write under a condition leaves the field out. A library class sets nothing the run reads. The pack's `thrownStatusFields` says which fields the framework sends for an error nothing handles, and the first of them from 400 to 599 becomes the throw's `statusWhenUncaught`. On a route with no error handler the adapter turns that throw into the response straight away, as Express does. A function the walk reaches from a route is read with no fields, since routes of different frameworks may call it. Its throw keeps the fields it sets, and composition sends the status on each route whose framework declares them.

In an error handler, the matcher reads `res.status(err.status || 500)` as a status taken off the error, with 500 for an error that has none. It matches `err` by the handler's error parameter itself, so a callback inside the handler with an `err` of its own isn't read as the handler's error. Assembly puts that on the path as `handedError`, beside the class tests the path is under, and composition sends the status each throw set. The extractor's DESIGN.md describes that step.

`resolve/caughtBy.ts:rethrowsWhatCallsRaise` finds a `throw error` in a `catch` whose `try` calls only project functions the run read. That throw raises what those calls raise, which the route gets from their summaries, so assembly marks it `raisedAtCalls`.

## A status set before the response is sent

A handler can set the status on a line of its own and send the response later:

```ts
if (req.params.id === "x") {
  res.status(404);
}
res.statusCode = 409;
res.writeHead(410);
res.send("missing");
```

A pack lists these spellings in `statusWrites`: a method on a parameter with the status at an argument, or an assignment to a property of a parameter. A terminal pattern can also give its own with `statusFrom`, as the extractor's DESIGN.md describes, and `parameterRoles.ts` turns that into the same status write, at the position its role has in the unit. `statusWrites.ts:findStatusWrites` finds each one in the body that isn't part of a terminal's own chain, and reads its status the same way a terminal's is read. A status written as a choice gives one status per arm, and one the evaluator can't settle is `dynamic` with its source text.

Assembly hands each write to the path engine as a mark. A path remembers the marks it passed, and two paths that passed different marks are kept apart, so a write in one arm of an `if` gives the response after it one transition per arm.

A terminal whose pattern sets `sendsWrittenStatus` or `statusFrom`, and that has no status of its own on that call, sends the status of the last mark on its path, or its default when the path passed none. A `statusFrom` whose `keeps` is `"first"` sends the first mark instead. `res.status(201).json(...)`, `res.redirect(...)` and `res.sendStatus(204)` keep their own. The writes a unit's patterns declare are read together, so a terminal sends a status any of them set on its path.

When the path hands the response object to a call suss can't follow, at a point where a status that call sets would be the one sent, the terminal keeps the status it read and gets a `statusDoubt` with the call's text. For a library that keeps the last write, that is a call after the write the status came from, or any call when the path wrote none. For one that keeps the first, it is a call before that write. Assembly finds these calls with `firesOn`, the test that places effects on branches, so a hand-off under an `if` puts every branch it can reach in doubt.

A write that passes only the status is dropped from the effects, since the response now has its status. A write that passes more, such as the headers in `res.writeHead(200, headers)` or in `res.set(headers).status(200)`, stays an effect for the rest.

A write inside a loop body doesn't reach a response after the loop, and a unit whose paths degrade drops its marks, so both send the default as before. A write that runs on only some paths through its own statement, such as `ok || res.status(500)`, gives the response a `dynamic` status with the write's source text.

## A return through a project helper

A handler often builds its response in a function of its own:

```ts
return logAndRespond("Queue unavailable.", { status: 503 });
```

with the helper in another file:

```ts
export function logAndRespond(body, { status = 200 } = {}) {
  console.info(body);
  return new Response(body, { status });
}
```

Nothing at the return matches the pack's `new Response(...)`, so on its own the handler gets no transitions, and the calls it makes land on no branch. `returnedHelper.ts:tryMatchReturnedHelper` reads the helper with the caller's own response patterns. Each of the helper's parameters is replaced by what this call passed, a destructured parameter included, and a parameter the call left out takes its default. A parameter the helper writes again is left as it is, except that `status = status || 200` and the other fallback writes keep a value the call wrote out, so `respond(res, 404)` is still a 404. Every response the helper builds becomes a response of the caller, placed at the caller's return. The terminal goes on the return statement and not on the call, so the call to the helper is still an effect and the helper's own summary is still reached through it. A status the helper cannot settle is recorded as `dynamic` with the helper's source text.

Which of the caller's patterns apply inside the helper:

- A pattern on a call by name, such as `NextResponse.json` or `Response`, applies as it is.
- A pattern on the response object a handler was given, such as Express's `res.status(n).json(body)` or Hono's `c.json(body)`, is left out. A helper the caller passes that object to is read wherever the call is written, returned or not, as the next section describes.
- A pattern that matches a returned object reads helpers itself, through `helperResolution.ts`, so it is not applied again here.
- A pattern that takes any returned value as the response, as Fastify's and the Workers pack's do, is left out. It would take every value the helper returns. When the helper builds no response, that pattern still applies to the caller's return as before.
- A throw is left out. A helper that throws makes the call throw wherever it is written.

A helper that returns another helper's call is followed again, up to four deep, and a helper is never read while it is already being read. A call to a parameter of the function is not followed. The function behind it is whatever the caller passed, such as the handler a wrapper calls, which composition splices in. A branch of the helper that cannot run with the arguments this call passed is left out, by the same test the returned-object reader uses.

`boundConditions.ts` decides a test only when the arguments settle it on their own:

| Test | Decided when the tested value is |
|---|---|
| `>`, `<`, `===` and the rest between two values | two numbers |
| `x === undefined`, `x !== undefined` | a literal |
| `x == null`, `x != null` | a literal |
| `typeof x === "string"` and the other equalities | a literal |
| `x instanceof C` | an object literal, for any class but `Object` |

A literal is a number, string, boolean, `null`, `undefined`, object, array or function written out. An object or array literal is never undefined or null. Any other test keeps both of its arms. A name takes the call's argument only when it resolves to the helper's own parameter, so a callback inside the helper with a parameter of the same name keeps its own value. A test, a status, a body and an argument passed on to another helper all look the name up through `helperArguments.ts:passedFor`. A test written into the caller's summary has no syntax behind it to resolve. There, a test on a name that a callback inside the helper declares again keeps only its text, since suss can't tell which of the two it tests.

## A function the handler hands its response object to

```ts
if (!req.query.id) { sendError(res, 400, "id"); return; }
if (!guard(req, res)) { return; }
await pipeline(createReadStream(path), res);
render(page, res);
```

`responseHelpers.ts:responseHelperCalls` looks at every call in the body that passes the response parameter, written anywhere. A call to a project function is read as the Ruby adapter reads a method that renders: the function's body is read with the caller's response patterns and status writes, moved to the parameter that takes the object, with each parameter replaced by what the call passed. Its returns and its end are read as paths that go back to the caller. The call becomes a hand-off with `writesResponse` set. `splitAtHandOffs` in the extractor ends the caller at the call on each path where the function sends, and goes on past it on each path where it returns. A function that never sends, such as one that sets a header, leaves the caller as it was. A call in the loop around a path may have run on an earlier pass or not, so the path goes on both ways. A path that states every guard on the call ran it on its last pass, and goes on only past it. When the function always sends, only the way where the call didn't run is left, as for a `400` sent in the loop before the call. The handler goes on once past the call along all the paths through the function that return, under the tests every one of them takes, since it goes on the same way past each. Its own tests on what came back split it from there. A handler that checks 20 parameters through `parseNumber(res, value, fallback)`, which returns on two paths and sends on one, then has 21 paths and not a million. Calls in a loop, or under guards the branch doesn't state, can still give more than 16 ways through the calls to functions that send. Past 16, the ways go on as one, under the tests all of them take and a test that says suss didn't list them, and the split goes on through the calls after, so a later call that always sends still ends the branch. The ways past a client's calls to helpers that read the response are listed one by one, since each is a status the client handles. Past 256, they are joined by the statuses they test. A function is read once for all the calls in one handler that pass it the same arguments. Two arguments are the same when they're written alike and each name in them is declared in the same place, so `code` set to 400 in one block and to 404 in another reads the function twice. Every catch prints as `catch`, so a call in one catch and a path through another compare by the try each catch handles, which the path engine and the guards on the call both record as `handlerOf`. A path through the function whose tests can't come out that way with this call's arguments is left out too, so `if (code !== undefined) res.status(code)` called with 204 has no path that skips the write.

A pipe is a call the pack declares with `parameterArgumentCall`. `argumentCall.ts` matches it only when the callee isn't project code, so a project method called `pipe` is still read as a helper. Its body is `unknown`.

A call suss can't follow is listed instead: a library, a function value, a call back into a function it is already reading, a function past four deep, a function with more than 16 paths that sends on some and returns on others, or a project function that itself makes such a call. The limit of 16 is the one the client hand-off and the Ruby adapter use. A function value includes a parameter the function was given, apart from two. A call to the continuation settles the path. A wrapper's call to the handler it wraps is a delegate terminal, and composition splices the handler in. `unreadSends.ts` runs the path engine with these calls and with what settles a path as marks. A send settles a path, and so do a call to the continuation and a call it is passed to. Assembly gives each path that passed one of these calls and that nothing settled a response at its return or at the end of the body. The response is unread, with the text of the last such call as its status. A Nest handler that takes `@Res()` already gets that response on every path nothing settled, and its text becomes the last such call too.

The continuation is `wraps.continuationParam` for middleware and the pack's `asyncRejections.continuationParam` for a handler. A `next()` inside a callback settles a path here, though it isn't read as a delegate yet.

## A response that is a property of a parameter

Fastify's reply has Node's own response as `reply.raw`. A pattern with `parameterProperty: "raw"` at position 1 matches `reply.raw.end()`. `shared.ts:isAddressed` is the one test of whether an expression is the response at a pattern's address, and every matcher on the response object goes through it. `shared.ts:addressesPassed` moves an address into a function the handler calls: `made(reply.raw)` puts the response at `made`'s parameter, and `done(reply)` keeps `raw` under `done`'s parameter. An object passed in moves it under the property that is the response: `send({ c, item })` puts it under `c` of `send`'s first parameter, which `isAddressed` finds as `opts.c` or as a name taken out with `({ c })` or `({ c: ctx })`. A property followed by a spread isn't read, since the spread can replace it.

## A reply sent somewhere else

```ts
reply.code(401).send({ error: "auth" });
return reply;
```

A Fastify handler returns or awaits its reply to say the reply goes out from a callback, and calls `reply.hijack()` to send through `reply.raw` itself. A pack lists these statements in `unreadSends`. `unreadSendSites.ts:findUnreadSendSites` finds each one in the body outside nested functions.

A `return reply` that matched is never also read by the `returnStatement` terminal, whatever order the pack lists its patterns in. Assembly turns on the floor of unread responses for it, as for a call suss can't follow. On a path that a send settled, it adds nothing. On a path nothing settled, it is a response suss didn't read, with the text of the last call that handed the response on as its status, or the returned value's text. The other statements become marks like such a call, so the response at the next return or at the end of the body is unread and has the statement's text.

## Sibling modules

- `shapes/shapes.ts` provides `extractShape`, which `extract.ts` calls on every return body and throw argument.
- `resolve/invocationEffects.ts` also walks function bodies, but it captures something else. Terminals capture return and throw outputs, and invocation effects capture calls made for their side effects.
- `discovery/shared.ts` provides the `DiscoveredUnit.func` and the pack's `TerminalPattern[]` that this layer receives.
