# How the extractor assembles a summary

This document covers these parts of `@suss/extractor`: how wrappers fold into a unit, how the throws of the functions a unit calls fold into it, which branch an effect belongs to, which response fields a client needs, when a program works without a variable, how the extraction cache decides what to reuse, and how an adapter loads a tree-sitter grammar. The [README](./README.md) says what the package is for.

## Composing the wrappers around a unit

What a route does on the wire includes more than its own body. Middleware, error handlers and validation hooks produce responses for the route without appearing in it. Before composition, a service whose auth middleware returned 401 looked as if every route disagreed with its contract.

A wrapper is a meta-function: it takes a unit and returns a unit. Once you know which call is the continuation, the wrapper's own body shows what it does, so the adapter reads the call to that parameter as a `delegate` terminal. A path through the wrapper that reaches the continuation hands control to the wrapped unit. A path that ends first responds on its own.

```
composed = the wrapper's short circuits
         + the wrapped unit's own transitions
```

A pass-through contributes nothing. It passes the request on without responding, so the unit's own outcomes already describe what a caller gets on that path, and what the wrapper did along the way is in the wrapper's own summary. The earlier design paired every pass-through with every outcome of the unit. On an app with ten branching filters in front of every route, that turned each route into a summary of hundreds of transitions. They repeated every filter's effects, and all of them described the same two outcomes.

`composeWrappers` applies this across all the summaries in a run. It reads the `wrappers` metadata a unit records, finds each wrapper's summary by file and name, and lists their responses outermost first, in the order `mw1(mw2(handler))` reads. A wrapper the framework only calls on a throw goes last, and its responses are listed when some path ends by throwing, through the unit or through a wrapper in front of it. A Rails `rescue_from` handler covers a raise in a `before_action` the same as one in the action.

A handler whose reference lists the classes it `catches` runs only for a throw of one of those classes or a subclass. The throw's `exceptionType` and `exceptionAncestors` say which classes it is. Handlers that list classes are tried in the order they are listed, and the first one that catches the throw ends the search. When the throw's ancestry is incomplete, a handler that says `mayCatchUnreadClasses` may catch it too, and a handler that says `mayCatchAny`, because the run could not read some of its classes, may catch any throw. Composition adds that handler's outcomes with `wrappers.catchUncertain`, and so does a handler that surely catches the throw but comes after one that may. A throw with no class may be caught by any of them. A handler registered more than once adds its outcomes once, uncertain only when no registration surely catches the throw. The checker counts an uncertain outcome as reached through a condition it could not read, so no finding says the route sends that status. A handler that lists no classes runs for every throw, which is how the TypeScript adapter records an Express error middleware.

Starlette and Flask hand an exception to the handler registered for the class nearest it in its ancestry, whatever order the handlers were registered in. A reference that says `picksNearestClass` is tried that way: the handler for the throw's own class first, then the one for each class it inherits from in turn, and last one that lists no classes, which those frameworks keep for any exception no other handler takes. Handlers without the flag are tried before those, in the order listed, as a flask-restx `Api` tries its own before the app's.

A handler can also be registered for a status, as in `@app.exception_handler(404)`. Its reference has `catchesStatus`, with the status and the field of the error the framework compares it with. The handler gets the errors of the classes it lists that have this status, ahead of the handlers for a class. When the run couldn't read the error's status, the handler only may catch it.

A framework may also respond to some exceptions by itself. FastAPI registers a handler of its own for `HTTPException`, so an app's handler for `Exception` never gets one, and a flask-restx `Api` responds to an HTTP error before it tries the handler registered for no class. A pack states the classes and when the framework's turn comes, and `ComposeOptions.frameworkCatches` has them by recognition:

| `turn` | When the framework responds |
| --- | --- |
| `nearestClass` | in the turn a handler registered for its class would get, ahead of the app's handlers for a class above it |
| `beforeDefault` | after the app's handlers that list a class, and before one that lists none |

With such a framework, a raise whose class the run couldn't read may go to any of them. The route then gets an `unreadOutcome` gap with the line of the raise. It gets no status for that raise, unless the first handler that would be tried catches every class.

Some wrappers run outside the framework's error handling, as Starlette's middleware does. Their reference has `outsideErrorHandlers`, with the classes whose handlers still get what the wrapper raises. For such a raise, composition leaves out every other handler and the framework's own response. When no handler is left, the raise stays a throw without a status, like any error nothing catches.

An error handler's own paths can test the class and send a status off the error, as Express error middleware does:

```ts
app.use((err, req, res, next) => {
  if (err instanceof NotFound) {
    return res.status(404).json({ error: "missing" });
  }
  res.status(err.status || 500).json({ error: err.message });
});
```

The adapter records on each such path, in `handedError`, the class tests it is under, the fields of the error its status comes from, and the status it falls back to. A handler catches a throw when every path the throw can take, going by those tests alone, responds. A path that hands the error on or throws again does not respond. Each path the throw takes is added once for each status it sends. Where the throw set one of the fields, as its `raised.statusFields` records, that status is sent. Where it set none, the fallback is sent with low confidence and the reason, which the checker reads the same way as an uncertain catch.

A throw can say the status the framework sends by itself when nothing catches it, in `statusWhenUncaught`. Rails sends 404 for a `RecordNotFound` no `rescue_from` covers. A filter has one summary however many controllers inherit it, and each controller has its own handlers, so the Ruby adapter leaves the filter's raise as a throw with that status and composition settles it on each route. Where no handler on the route catches the throw, it becomes that response. Where a handler only may catch it, the throw and the response both stay. Where a handler surely catches it, the throw stays and the handler's outcomes are added beside it.

An error handler the run has no summary for, such as one a package exports, may send anything. Where one may catch the throw, the framework's status is low confidence with that handler as the reason, and the throw stays beside it.

Some frameworks send a field of the thrown value as the status instead. Express sends `err.status`, else `err.statusCode`. A helper can be called from routes of two frameworks in one run, so its throw keeps only the fields it sets, in `raised.statusFields`. The adapter passes each framework's fields in `ComposeOptions.thrownStatusFields`, by the name a route's binding gives as its `recognition`, and composition reads the status on each route with that route's framework's fields. A wrapper has no binding, so it keeps a throw whose fields any framework in the run sends, and the route it runs in front of settles it.

A response that keeps the class it raises in `raised`, as FastAPI's `HTTPException` does, is settled the same way, with its own status as the one sent when nothing catches it. Where a handler surely catches it, the response becomes a caught throw and the handler's outcomes take its place. Where a handler only may catch it, the response stays beside them. A handler that sends `exc.status_code` reads it through `raised.statusFields` like any other field.

A wrapper can be registered under a test of the request, as `before_action :check, if: :signed_in?` is. The reference lists those tests in `conditions`, and every one of them has to be true for the wrapper to run. Composition puts them in front of the conditions of each outcome the wrapper adds, so a 403 reads `signed_in?` and then the wrapper's own test. It leaves out a path of the wrapper that tests the opposite, unless something is called before that test that may change the answer. A wrapper whose own registration can't be true adds nothing. A handler registered under a test may not run, so the search for one that surely catches a throw goes on past it. `mayNotRun` is for the other case, where the run can't tell whether the wrapper is on the route at all, and it gives the outcomes a low confidence. Conditions don't lower it, since the run read them.

Any throw a handler on the route surely catches, with a `statusWhenUncaught` or without one, is marked `wrappers.caught`. The caller gets the handler's response and never the throw, so the checker counts that path as read. A throw no handler surely catches stays unmarked, and the checker counts it as a status the framework may send that no transition gives.

Every transition a wrapper contributed records which wrapper under `wrappers.from`, so a reader asking why a route returns 401 lands in the middleware.

A wrapper in front of many routes may send something on only some of them. A reference with `mayNotRun` is for a wrapper that may not run for this route, and all its outcomes there are low confidence with that reason. An outcome with `wrappers.testsRequestPath` comes after a test of the request's path in the wrapper's own body, such as `pathname.startsWith("/admin")`. Composition doesn't decide the test for each route, so that outcome is low confidence on every route, and the reason quotes the test. A reference with `unresolved` is for a wrapper in the project that the run couldn't follow to a function.

For everything else, a reader follows the chain in `wrappers.applied`. The effects along a whole request come from the wrapper summaries the chain points at. Those are what `inspect` prints under `Reaches:` and what `inspect --diff` compares. The CLI records a `wraps` call fact for each link, so the same reach walk that follows a call out of a route also follows the framework's call into a filter. Counting effects there counts each filter once, however many routes it covers.

A guard or middleware that comes with a library has no summary, since its code isn't in the run. Its pack lists what it sends, in `libraryWrappers`. The adapter reads the arguments the code passes, and `libraryOutcomes` decides from those and the project's version which of the listed refusals apply. The result goes on the reference, under `library`. Composition then lists those refusals as it lists the responses of a wrapper it has a summary for, so scopes and error handlers apply to them too. The checker reads the same list. When the pack says the list is all the wrapper sends, a finding about another status on the route isn't doubted on the wrapper's account. A status under `mayAlso` never becomes an outcome of the route, since nothing in the code says whether it's sent. The checker only takes it as one a client may handle.

An adapter asks `referenceWithoutFunction` how a route refers to a guard it has no function for. The answer is the pack's list when that has the guard, and otherwise the reference is `unread`. Composition writes the gap for it. That is one place for every language, and it runs after scopes are applied, so a guard on another path leaves no gap.

Composition does not read the following:

- **Anything after the continuation returns.** A middleware that inspects the response on the way back out is read up to the `next()` call and no further.
- **A wrapper whose continuation the pack does not declare, or whose call the walk cannot see.** There is no record of where control passes on, so every outcome the wrapper has is listed, including the ones that would have been pass-throughs.
- **A throw the walk never saw.** An error handler's responses are listed on the routes that some path throws out of. A route whose 500 comes from a call the walk could not follow therefore still does not report 500 as a transition. The contract comparison below is the one place that counts it anyway.
- **Registration order against route order.** A wrapper registered after a route still applies to it.

### The declared contract, compared again

`assembleSummary` compares a route's declared responses with its own body. It records a gap for each status that is declared but never produced, or produced but never declared. That comparison runs before anything around the route is read. So when a contract declared the 401 that the auth middleware returns, it used to be reported once per route as declaring a status nothing produces.

`composeWrappers` runs the same comparison over the composed transitions and replaces those gaps. A status a wrapper produces counts as produced. A status the contract leaves out is reported against the wrapper by name: "requireCaller, registered around this handler, produces status 429 which is not declared in the hono contract". An error handler's responses count as produced on every route it covers, whether or not a path through the route was seen to throw, because anything the route calls can throw at runtime. A run with `gapHandling: "silent"` gets no gaps from this step either.

## The throws of the functions a unit calls

A route that calls a helper which raises `HTTPException(404)` sends a 404, although nothing the route writes says so:

```python
def find_orchard(orchard_id):
    if orchard_id not in ORCHARDS:
        raise HTTPException(404)
    return ORCHARDS[orchard_id]

@app.get("/orchards/{orchard_id}")
def read_orchard(orchard_id):
    return find_orchard(orchard_id)
```

Each adapter records the raise on the helper's own summary, the one the walk that follows a route's calls gives every function it reaches. A raise the framework sends with its own status, such as FastAPI's `HTTPException`, is a `response` transition there, and it keeps the class it raises in `raised`. Composing the wrappers puts that response through the route's error handlers, since a handler registered for its class or a class above it replaces the status. Any other raise is a `throw`, with the status the framework sends for it in `statusWhenUncaught` when it has one, as NestJS has for `NotFoundException`.

`composeCalleeThrows` runs before the wrappers are composed, and `composeUnits` runs the two in that order, which is what every adapter calls. It asks two rules what each helper can end with: what it ends with itself, and what any helper it calls can end with. The facts come from the summaries, so the answer is the same on a cache hit. Each route and each wrapper then gets a transition for every outcome at each call it makes to a helper. The transition's conditions are the guards the call is written under, followed by an opaque condition that quotes the call, `find_orchard throws`. Two raises that end the same way are one outcome, both in the rules, which keep a row per helper and outcome, and at the call. The transition's id is built the way a raise the unit writes gets one, from the unit's name, the status and the conditions. A call reaches the same summary the link step points it at, whether or not calls have been linked yet.

What becomes of a throw depends on the unit:

- A route with no error handler gets the status the framework sends for it straight away.
- A route with error handlers, and a wrapper, keep the throw, and composing the wrappers settles it on each route, the same as a throw the route writes itself.
- A throw with no status the framework sends counts only on a route with an error handler that surely catches it: one that lists its class or one it inherits from, one whose paths test for its class, or one that lists and tests no class and responds on every path. The last of these catches a throw whose class the run didn't read as well. Any other such throw stays on the helper, unless the route's path ends at the call. What the route sends for it is not known, and a throw no handler surely catches would put every status from 400 up in doubt on the route.

A `catch` that throws what it caught again, around calls that all go to code the run read, throws only what those calls raise, and the route already has those from their summaries. The adapter marks that throw `raisedAtCalls`, and composition marks it `caught` and does not put it through the error handlers. Otherwise every handler's outcome would land on the route. The mark is right only while the calls pass on what they raise. Where a call raises something that a handler on the route may catch and the call passes nothing on for it, `composeCalleeThrows` takes the mark off, and the throw reaches the handlers itself. A wrapper passes on no throw without a status, so its mark comes off whenever such a throw gets past its call.

A status the route's contract declares that only a helper sends counts as produced, by the same comparison composing the wrappers runs.

### A call that never comes back

Some helpers throw on every path, and the caller's path ends where it calls one:

```ts
if (!team) {
  refuse({ message: "no team", statusCode: 404 });
}
return team;
```

Without that, the route would send its 200 whether or not there is a team. So an adapter ends the path at the call, the way it does at a `throw` statement, and marks the call `neverReturns`. The 200 then has `team` as its condition. `composeCalleeThrows` gives the path that ends there what the helper raises, with the path's own conditions. It adds `refuse throws` as a condition only when the helper can raise more than one thing.

`AlwaysThrows` works out which functions these are, over the same path engine that reads every other function. A language only says what the statements of a function are and which calls are in them. A helper that calls a helper that always throws comes out by itself. While a function is being read, a call of it counts as one that ends the path, so a function that only ever calls itself always throws too.

A path has to go on whenever the call may come back. These calls don't end it:

| The call | Why it may come back |
|---|---|
| `refuse?.(error)`, `guard&.refuse` | It may not run at all. |
| an `async` helper nobody awaits | The error stays in the promise or the coroutine. |
| a method a subclass declares again, in any file | The subclass's own may run. |
| a member another file writes a function into | That function may run. |
| a function out of a table, or one of several | Another entry may run. |
| `with suppress(...)`, or a manager of the project whose `__exit__` may return something true | The error may stop there. |
| in Ruby, a call with a block, or a method a class defines in two places | What runs isn't settled. |
| in Python and Ruby, a method that raises `NotImplementedError` | A subclass is meant to declare it, and may be in another project. |

Asking what every call runs would cost too much. Python and Ruby list the functions whose last statement may throw, and ask only about a call with one of their names. TypeScript asks the type checker, which has the answer already.

A path like this depends on code in other files, and two edits need care with a cache. When a helper that always throws gets a way to come back, its file has changed, and every path that ends at it was read from that file. When somebody writes the first helper with a name, no earlier run read its file. So each Python and Ruby file notes which of the names are in its text, and the next run looks again.

### Handlers around a call or a raise

A handler written around the call stops what the helper raises before it reaches the route:

```ts
try {
  return await this.items.find(id);
} catch (error) {
  if (error instanceof HttpException) {
    throw error;
  }
  return null;
}
```

A `NotFoundException` from `find` gets out of this `catch`, because `HttpException` is one of its ancestors and that path throws it again. A `TypeError` stays inside. Each adapter puts the handlers around each call in `caughtBy` on the invocation effect, innermost first, and does the same for a raise with a status on its branch. `getsOut` says yes, maybe or no for one exception and those handlers.

| Language | What counts as a handler |
|---|---|
| Python | an `except`, a `finally` that leaves, `contextlib.suppress` in a `with`, `asyncio.gather(..., return_exceptions=True)` |
| Ruby | a `rescue` in a `begin`, a method or a block, a `rescue` modifier, an `ensure` that leaves |
| TypeScript | a `catch`, a `finally` that leaves, `.catch(f)`, the second argument of `.then`, `Promise.allSettled` |

A handler lists the classes it catches and the paths through it that raise the caught error again, each with the class tests on the way (`isinstance`, `is_a?`, `instanceof`, and `not`, `and` and `or` of them). A path that raises something the run cannot be sure is the caught error, such as `raise e` after `e = wrap(e)` or `next(err)`, may raise it again.

An async helper's raise rejects the promise or coroutine its caller gets, and the summary says so with `rejects`. Each handler records whether it sees a raise while the call runs, a rejection, or both. `return fetch(id)` inside a TypeScript `try` rejects after the `try` is over, so the `catch` never sees it, and a call written in a callback may run once the `try` is over.

The class of what was raised comes from different places in each language:

| Language | Where the class and its parents come from |
|---|---|
| Python | the project's `class Lost(Missing)` declarations, Python's own exception classes, and the pack: `raisedClass` on a status call says which class `abort(404)` raises, and `libraryExceptions` lists a library's classes with their parents and the status the framework sends for each |
| Ruby | the project's `class Lost < Missing` declarations, and the pack's `libraryExceptions` |
| TypeScript | `extends` clauses, the library's type declarations included when they are installed |

A class whose parents the run did not read has incomplete ancestry, and a handler that lists a library class may catch it. When such a handler, or a path that may raise again, decides whether an outcome reaches the route, the outcome gets `catchUncertain`, and a finding about it is low confidence with that reason.

An adapter may also say a handler around a call or a raise may not see what is thrown (`thrown: "may"`), and give the reason. The Ruby adapter does that for a call that rescues from a version of a gem it couldn't read. The first handler on the way that may let the throw through decides: when it has a reason, the outcome is low confidence with it, beside `catchUncertain`, and so is the outcome an error handler sends for that throw. A helper's raise that reaches its caller through another call keeps `catchUncertain` but not the reason.

A raise of what a handler caught raises the class the handler lists or any class under it, and its throw says so with `mayBeSubclass`. A later handler that lists the same class or one of its parents surely catches it. One that lists a class under it may catch it: the reference of each handler records the parents of every class it lists (`catchesAncestry`), and composition looks for the raised class among them. When those parents reach a class the run didn't read, the value of `mayBeSubclass` decides: `"any"` says a class the run didn't read may be under the raised one, and `"read"` says only a class the run read can be. The adapter picks the value, since only it knows whether the raised class is the language's own, a library's or the app's. A `raise Lost` or `throw new Lost()` builds that exact class and leaves `mayBeSubclass` unset.

Which unread class may be under which class follows the gem assumption each adapter states: a library's class inherits from the language's own classes and from classes of its own library, never from the app's or another library's. A library is the root of a class's qualified name, as the adapter reads it. Each class record says which libraries an unread class under it may come from (`subclassesFrom`: any library for one of the language's own classes, its own for a library's class, unset for a project class), and which libraries the unread classes in its own ancestry come from (`unreadFrom`). `catchMatch` compares the two: a handler may catch a throw whose ancestry is incomplete only when one of its classes may have that throw's unread parent under it, and a raise again may reach a handler for a class with unread parents only when that parent may be under the raised class. A record without them gets the answer `mayCatchUnreadClasses` and `mayBeSubclass` give by themselves.

A raise can also be of one of several classes the adapter knows, listed in `raised.orClasses` beside `exceptionType`. Werkzeug's `abort(code)` raises the class it has for the status. When the adapter can't tell the status, it lists every one of those classes. `catchMatch` asks about each class and combines the answers: a handler that catches all of them surely catches the raise, one that catches none doesn't, and any other handler may catch it.

`raises` has the outcomes that surely leave a helper, and `mayRaise` adds the ones a handler on the way may catch. `composeUnits` takes `caughtBy`, `neverReturns`, `raised`, `handedError`, `raisedAtCalls`, `rejects`, each handler's `catchesAncestry` and each throw's `subclassesFrom` and `unreadFrom` off every summary when it is done, so they never reach the output.

### Gaps in reading handlers

This step does not read the following:

- **A throw inside a `try` is not walked into the handler that catches it.** The path engine ends a path at an explicit `raise` or `throw`, so the path never reaches the `except` or `catch` that runs next. A raise with no status, such as a client's `throw new Error()` when the response is not ok, keeps its branch whatever catches it, because that branch is the only place its condition is recorded. Walking the throw into the handler is the fix, and it is a change of its own.
- **A decorator or a middleware that swallows.** The handler is in code that runs around the route, and the run reads only the route's own body for handlers:

  ```python
  def quiet(view):
      @functools.wraps(view)
      def wrapper(*args, **kwargs):
          try:
              return view(*args, **kwargs)
          except HTTPException:
              return None
      return wrapper

  @app.get("/items/{item_id}")
  @quiet
  def read_item(item_id):
      raise HTTPException(404)
  ```

  ```ts
  app.use(async (ctx, next) => {
    try {
      await next();
    } catch {
      ctx.body = [];
    }
  });
  ```

  Both routes are listed as sending 404, and neither does.
- **A Python `with` whose manager is not `contextlib.suppress`.** The run does not read a manager's `__exit__`, so it takes the error to go on through. Nearly every manager a route enters (a file, a lock, a transaction, a session) raises it again, and marking each one maybe would put most of a route's statuses in doubt.
- **A call whose body runs later.** Calling a generator function, or handing a coroutine to a task, runs none of its body at the call, and a raise in it is read as though it did.
- **A call the link step cannot place.** A helper reached only through a table of functions, or one the walk stopped at, adds nothing.

## Which branch an effect belongs to

An adapter finds the calls a body makes in one pass, and finds the branches separately. Something then has to decide which branch each call runs on. `firesOn` in `effectGuards.ts` makes that decision, and all three adapters call it for every effect a body produces: a plain call, and the database work, environment read or print a pack recognized at a call. A transition lists only the effects that can run before its terminal, so a route that raises 404 before it writes does not list the write on the 404.

Each effect comes with its site: the line the statement holding the call starts on, the guards the call is written under, for a call in a `finally` or `ensure` body the first line of the try it cleans up after, and for a call in one clause of a try the lines of the other clauses. Each branch comes with its conditions, its terminal, and the lines of the outermost loop the terminal is written in, if there is one. A call belongs to a branch when one of these is true:

- **The call is written inside the loop around the terminal.** An earlier pass may have run it, so it stays whatever its guards say about the last pass. In `for (const id of ids) { if (!id) return res.status(400).end(); await save(id); }`, the 400 lists `save`, since it ran for the ids before the empty one.
- **The branch did not record any of the call's guards the other way around, and the call is written no later than the terminal's last line.** A call inside `if (flag)` stays off every branch that recorded `!flag`, and a call written after an early return stays off that return's branch. The test uses the terminal's last line because `return new Promise((resolve) => resolve(read()))` runs the call inside its own expression. A cleanup call is tested by the first line of its try instead of its own line, so it is on every branch that ended inside the try or after it, and off a branch that ended before the try started. A call in one `except` or `rescue` clause, or in a try's `else`, stays off a branch that ends in another clause of the same try, since only one of them runs and the guards on all of them are the same `catch`.

When suss cannot tell whether an effect runs before a terminal, the effect stays on the branch, because leaving out an effect that can run is as false as listing one that cannot. A call into an unread function that may throw is the usual case: everything written in the `try` before that call stays on the `catch` branch. A Ruby block lowers to a loop, so a call later in a `transaction do` block also stays on a terminal earlier in it, though the block runs once. A callback is not a loop to the path engine, so a TypeScript `forEach` whose callback throws loses the calls after the throw on earlier elements.

Where the loops and the tries are comes from the path engine. Each lowering gives a loop and a try the lines it is written on, and `placeTerminals` reads them off the lowered tree the engine already walks, for every terminal it was given. The Python and Ruby adapters ask it about the statements their calls are in, which is how a call in a cleanup body gets its try. `enumerateCallStatements` places the statements of a cleanup body without asking for their paths, so a call in `finally` does not make the engine give up on the rest of the body.

The engine walks a cleanup body when it has a terminal in it or may leave: with a return or a throw, or with a `break` or `continue` of the loop around the try. A body that leaves replaces what the try was about to do, so an exit inside the try waits for it. The walk starts once for each way the try was left, and a path that gets through the cleanup ends the way it was going to. A path the cleanup ends itself has the cleanup's outcome alone. An adapter says through `isResult` what the function gives back or throws, which is all that such a body replaces. A response that Express or Rails has sent stays sent, whatever the `finally` returns, and a call in a returned expression has run. Through `sendsResponse` it says which exits have sent one, since a path that did has no other outcome.

A loop like `while (true)` never gets to the code after it, but a worker does all its work in one:

```ts
while (true) {
  const message = await receive();
  if (message.bad) throw new Error("bad");
  await save(message);
}
```

The path engine gives this function a second path beside the throw, which stays in the loop. It ends with the paths that run off the end of the body, and it skips the lines after the loop. A `break` gets a path past the loop instead. Its test says nothing about the rounds before the last one, so that path doesn't have the test as a condition. A request handler doesn't send anything while it stays in a loop, so there the second path is left out when a return or a throw can end the loop. The path of that return has the loop's effects too.

The guard test and the line test are each needed, and ordinary code gets each one wrong on its own.

```ts
const found = await dynamo.send(new GetItemCommand({ TableName: "Invoices" }));
if (!found.Item) {
  return { statusCode: 404, body: JSON.stringify({ error: "no invoice" }) };
}
return { statusCode: 200, body: JSON.stringify({ invoice: found.Item }) };
```

The read is under no guard, so guards alone put it on both branches, which is right. Source order alone would too. But `JSON.stringify` inside the 404 return is under `!found.Item`, and its line comes before the 200 return. Source order alone would put it on the 200 branch, where it never ran, and the guard test catches that. Now turn the example around and put the read after the 404 return. Guards alone would put it on the 404 branch, where it also never ran, and the source-order test catches that.

The first test checks whether the branch contradicts the guard. It does not require the branch to repeat the guard, because a branch often has no record of a guard at all. The path engine makes a loop opaque, so a terminal after the loop records nothing about an `if` inside the loop body. The same happens for a call inside a `catch`, or inside a callback the walk descended into. The most common case in this repo is an accumulator: a loop that pushes into an array under a condition, then returns the array. If the branch had to repeat the guard, those pushes would come off the only branch there is, and the unit would come out calling nothing at all. So when the branch is silent about a guard, the effect stays, and only a guard recorded the other way around removes it.

Guards are compared by the condition's polarity and the text it was written as, the same key a transition id is built from. An adapter therefore has to write a guard on an effect the same way it writes that guard on a branch. Otherwise the two never match, and the guard is treated as silence.

The text alone would still leave out calls that run:

```ts
if (conn) return res.json(cached);
conn = await open();
if (conn) await close(conn);
return res.status(201).end();
```

Every path to the 201 went past the first test with no `conn`. If the second `if (conn)` were the same test, `close` could never run on that path. So `sameTest.ts` also asks whether both places read the same values, which `TestsOfFile` in `@suss/resolution` works out from the function's body. A write in between makes them two tests, and so does a call or an `await` when other code may write what they read, as it may a field. When suss can't tell, they count as two, and the call stays listed.

The arms of a `switch` need one more rule, since two of them never have the same text:

```ts
switch (req.body.kind) {
  case "shared":
    await lockAll();
    return res.status(201).end();
  case "own":
    await lockOne();
    return res.status(202).end();
}
```

Nothing on the path to the 202 says that `kind` isn't `"shared"`. But a `switch` enters one arm, so `lockAll` can't have run there. The same goes for a `match` in Python and a `case` in Ruby. Two cases are left out. An arm without a `break` goes on into the next one, so both can run. And when the path ends after a loop or a callback around the `switch`, another round or call may have gone through the other arm.

A call can also be in the label, as in `case await isOwner(id):`. That one runs on every path that didn't enter an arm above it, whichever arm the path takes afterwards. So its conditions are the tests of the arms above, turned around, as they are for a call in the test of an `else if`.

An adapter says where it read each condition by passing a `ReadsPlace`. The place is kept beside the condition for the length of the run and never gets into a summary. The Go and Rust adapters don't pass one yet, and a condition that a pack writes has no place in the source. Those are compared by their text alone.

## A status written earlier on the path

Some libraries set the status in one statement and send the body in a later one:

```go
w.WriteHeader(http.StatusCreated)
json.NewEncoder(w).Encode(order)
```

```ts
ctx.status = 404;
ctx.body = { missing: true };
```

A terminal pattern says so with `statusFrom`. `earlier` is the call or property write that sets the status, on the parameter with the role `on`, and `otherwise` is the status the library sends when the path wrote none:

```ts
statusFrom: {
  earlier: { method: "WriteHeader", at: 0, on: "writer", keeps: "first" },
  otherwise: 200,
}
```

The terminal sends the status of the write its path passed, or `otherwise` when it passed none. `keeps` says which write that is when a path passes more than one. net/http keeps the first `WriteHeader` and ignores the calls after it, and Koa and Express send the last status set. A write whose status doesn't settle to a number gives the terminal no status. A terminal that writes its own status, such as `res.status(201).json(order)`, keeps it.

A path can also hand the response object to code suss can't read before the terminal, such as a library function or a function value. That code may set the status itself, so the status suss read may be wrong. The terminal still sends the status it read, and its `statusDoubt` gives the reason. The transition then comes out at low confidence with that reason, and the checker's `partlyRead` marks the findings about that transition low with the same reason.

Only a hand-off at a point where its status would be the one sent counts. For a library that keeps the last write, that is a hand-off after the write the status came from, or any hand-off when the path wrote none. For one that keeps the first, it is a hand-off before that write. `stampAudit(res); res.status(201); res.json(order)` sends 201 at full confidence. An adapter finds the hand-offs that run on a branch with `firesOn`, as it does for effects.

The TypeScript adapter reads `statusFrom` into the status writes and the default it already reads for Express's `statusWrites` and `sendsWrittenStatus`, so both spellings send a status the same way and both get the doubt. The Python and Ruby adapters read a status set before the body through their own packs' `statusWrites`.

## Which response fields a client reads

A client's `expectedInput` lists the fields it reads off a response, and `misreadProviderResponse` compares that list with the bodies the provider sends. A client rarely reads a field off the response variable itself:

```ts
const res = await fetch(`/orders/${id}`);
const order = await res.json();
return order.customerName;
```

```python
resp = requests.get(f"{BASE}/orders/{order_id}")
order = resp.json()
return order["customer_name"]
```

```ruby
response = Faraday.get("#{BASE}/orders/#{id}")
JSON.parse(response.body)["customer_name"]
```

`placesInResponse` in `responseReads.ts` says where a value is in the response, as the members read off the response to reach it: `["json", "customerName"]` for the first, `["body", "customer_name"]` for the last. It needs three things from the adapter:

- **The walk.** `stopsOf` asks `@suss/resolution` with `wantedInputRead`, which follows a name to what it was written as and a read to what it was read off, and stops at a call. `order` stops at the call `res.json()`. A walk also stops at a node the adapter knows, because Python reads `requests.get(url)` as an entry of the `requests` module at a computed key, and the walk would otherwise go straight past the request.
- **The request.** `isRequest` says which node is the call whose response this is. In a TypeScript helper the response was handed to, it is the helper's parameter instead.
- **The steps.** `hopOf` says which nodes are a value taken from another: a body member such as `res.json()` or `response.body`, a decoder such as `JSON.parse(text)`, a key read such as `order["lines"]`, and in TypeScript the parameter of a `.then` callback. The adapter follows these itself, so only a name at the end of the steps costs a question, and every name a body reads is asked about at once.

A value whose walk ends at the response along two different paths can be at either place. After `const shown = data ?? previousData`, `shown?.title` is a title off `data` or off `previousData`. `everyPlaceInResponse` gives both, and `readsAtPlaces` turns the read into one for each place. The reads stand in for each other like the fields of `body.message ?? body.error`, so suss doesn't ask the provider for both. In a value with more than four places the reads are left out, which also covers a loop such as `page = page.next`. `placesInResponse` is for a caller that needs one place, such as a helper's result, and returns null for a value with two.

A value has no place when one of its walks ends at anything else that could be a response, such as another call. A walk that ends at an expression written out, such as the literal default in `resp.json() if resp.ok else {}`, does not count against the place, since the caller reads the field off the response on the paths where it is the response. A read at a key the source computes leaves the key out of the walk's path, so a value read that way has no place either.

A client often unwraps the body in place, or uses one name for two responses:

```ts
let body = await res.json();
body = body.data;
return body.items; // data.items
```

```python
resp = requests.get(f"{BASE}/invoices")
payer = resp.json()["payer_name"]
resp = requests.get(f"{BASE}/receipts")
return payer, resp.json()["total"]
```

In TypeScript, Python and Ruby the walk gives each read the value its name has at that line, so `items` is read off `data`, `payer_name` goes on the invoices request and `total` on the receipts one. With `body = body.data` inside an `if`, `body` has two places after it, and `items` goes on both.

The Go walk follows a name to all of its writes, and so do the others for a read they can't place, such as one after a `return`. A write later in the file than the read is a value the read never sees, so `writtenAfter` drops it.

Each read goes on the branches `readsOn` in `effectGuards.ts` puts it on, which is `firesOn` with two rules stricter. The first is about guards. A call stays on a branch that says nothing about its guard, and for a call that is right. A read kept that way is wrong when the guard is a status test:

```ts
const res = await fetch(`/domains/${slug}`, { method: "DELETE" });
if (res.status === 200) {
  toast.success("Deleted");
} else {
  const { error } = await res.json();
  toast.error(error.message);
}
```

The caller has a fall-through branch with no conditions as well as the two arms. Under `firesOn` the fall-through reads `error`, the fall-through runs on a 200, and the 200 body has no `error`, so the check reported a misread that cannot happen. So a guard `decidesResponse` picks, a test on one of the pack's status or success members, has to be stated on the branch. Any other guard, such as `if (data.exists)`, keeps the `firesOn` rule, since it does not change which response the read sees. The loop rule is left out, since a read on an earlier pass says nothing about the response the branch ends on.

A guard counts wherever the client writes it. A status test in a `?`, an `&&` or an `||` decides whether the read behind it happens, the same as an `if`:

```python
return resp.json()["title"] if resp.ok else None
```

The lowering lists such a statement both ways, through the `keepsArms` test a client asks the path engine with. TypeScript finds a read's guards by climbing from it, so it has these already. Python and Ruby place a whole statement, so `behindTestsInExpression` adds the tests inside of it. A condition with several parts states each of them: after `if (res.ok && isFresh(item))`, `states` in `sameTest.ts` finds `res.ok` on that branch.

The second rule is about a `try`. When a call suss can't see into may raise, the branch into the handler says only `catch`, and any line of the body may have been the last one to run:

```python
try:
    resp = requests.get(url)
    resp.raise_for_status()
    return resp.json()["title"]
except requests.HTTPError as e:
    if e.response.status_code == 404:
        return None
    raise
```

A call in the body stays on that branch, because it may have run. A read doesn't, because the branch goes on to test for a 404 and `title` would be compared with that body. The branch that finishes the `try` has the read, so a server that never sends `title` is still reported.

`readShapeOf` turns the reads into the record a transition stores, nesting reads that share a member. A method called on a field of the body, such as `order.lines.map(...)`, is not itself a field, and the TypeScript reader drops it. Python and Ruby count only a key read, and only one under one of the pack's body members, since an attribute of the response object, such as `status_code`, is not part of the body.

A record is `nullSafe` when the code reads every field off it with `?.`, so the checker doesn't report it when the server can send null there. A read through a name doesn't know how the name's own expression read the object:

```ts
const next = body.page?.next;
if (next) {
  load(next);
}
```

Both reads of `next` are at `page.next`, and neither has a `?.`. So `readElsewhere` says how many steps the name's expression took, and `readShapeOf` leaves the read out when it decides about those steps. `body.page?.next` is a read too, and it decides.

Some code breaks when the name has no value. After `const page = body.meta?.page`, `page.id` throws when `meta` is null, so that read counts for `meta` as well. It doesn't count when a test of `page` comes before it, or when the name has a default. "A field the client tests first" below says how suss finds the test. In TypeScript a name from `const { page: { next } } = body` counts for all its steps, because no expression in the pattern is a read.

A read goes on a branch by the line of the statement around it, and a loop starts above its body. The condition of a `do ... while` and the third part of a `for` run after the body, so the TypeScript adapter gives them the line the body ends on. A path that throws in the body then doesn't read what the condition reads.

### A field the client can do without

Many clients read an error body like this, because one server puts the text under `message` and another under `error`:

```ts
throw new Error(body.message ?? body.error);
```

That client needs one of the two fields. With each read stored as a field it needs, a 404 with `{ error }` was reported as a body without `message`, on an app that works. So a read also says what the code does when the value is missing, as a `WhenMissing`:

| Written | `whenMissing` | Stored as |
|---|---|---|
| `body.message ?? body.error` | `another`, one of 2 | both optional, with the pair under `requiredAnyOf` |
| `body.message ?? "failed"` | `another`, one of 2, and only one is a field | optional |
| `body.items ? body.items.length : 0` | `tested` | an optional record |
| `const message = body.message` | `named` | whatever the reads of `message` say |
| `String(body.message) ?? "failed"` | none | needed |

`whenMissingAt` works it out for every adapter by climbing the expression around the read. The adapter's `FallbackReading` says how its language writes a fallback and a test. In Python and Ruby, that includes the default in `body.get("message", "failed")` and `body.fetch("message", "failed")`, and says that `body["message"]` in Python and a `fetch` without a default in Ruby raise, so no `or` after them ever takes over.

When a field is read twice, one read that needs it is enough to make it needed. A read that only tests the field doesn't change that for the others.

A default may also replace an object, as in `(body.error ?? {}).message`. The code can do without the object only when it can also do without the fields it reads off it, so this one still needs `error`, and `(body.error ?? {}).message ?? "failed"` doesn't.

A default that isn't a field also goes in `readsWithDefault`, with the fields before it. An optional `items` alone doesn't say whether the code has a default for it or tests it first, and the checker warns only about a default that no response ever replaces. The list is on the deepest record that has all of the fields, so `body.data?.items ?? body.items ?? []` is on the body. A choice that may take the body or the response itself, such as `body.items ?? body` or `body.items ?? normalize(body)`, is left out, because the code still gets a value from the provider. In Python and Ruby `body` is a name and not a read, so their adapters collect the names in a default with `namesInDefaults`.

A field can also leave the function with the object it's in, as in `return &order` in Go, and nothing here says whether anybody reads it. The adapter gives each such field `handedOn`, and `readShapeOf` makes it optional and lists its key under `handedOn` on the record. A read or a test of the same field on that path takes it off the list. An optional field alone would say that the code copes without it, and the checker could then never report a field that the server renamed.

In Python and Ruby a read is a key read and never a name. So `keyedReads` also takes the uses of a name that a key read was given to, and `message = body.get("message")` followed by `message or "failed"` doesn't need the message.

### A field the client tests first

This client works with either error body, because it only reads a field once a test has shown that the server sent it:

```ts
let message = "Failed.";
if (typeof body.error === "string") {
  message = body.error;
} else if (typeof body.message === "string") {
  message = body.message;
}
return message;
```

The arms come together again before the `return`, so the function has one branch, and that branch states neither test. `readsAfterTests` in `testedReads.ts` therefore puts what the tests have shown on the read. It asks the adapter for the tests that have come out one way before the read runs, and for what each one rules out. `shownAt` lists the members that the server sent wherever the read runs, and `nullSafeAt` gets the ones that aren't null. A field is optional when every read of it copes with a missing value or comes after such a test.

The adapter's presence reader treats all of these as the same question:

| | TypeScript | Python | Ruby |
|---|---|---|---|
| the value itself | `if (body.error)` | `if body.get("error"):` | `if body["error"]` |
| against nothing | `!== undefined`, `!= null` | `is not None` | `nil?`, `!= nil` |
| the key | `"error" in body`, `Object.hasOwn` | `"error" in body` | `key?` |
| the type | `typeof`, `Array.isArray`, `instanceof` | `isinstance`, a `case` | `is_a?`, a `when` |

Go has no value for "not sent". A field that the body leaves out keeps its zero value, so a Go client asks with `reply.Error != ""`, `reply.Code != 0`, `reply.Extra != nil`, `len(reply.Items) == 0` or a plain `if reply.Active`, and the Go adapter reads those the same way.

It doesn't matter whether an `if`, a ternary, an `&&`, a loop or a `switch` makes the test, or an `if` before the read that returns. A test through a name counts as well, as in `const { error } = body; if (error)`. In Python and Ruby, a read that raises for a missing key counts as tested when a handler around it catches exactly that error.

A name can be written more than once, and a test of it is only about the value it has there:

```ts
let user = body.owner;
if (!user) {
  return;
}
user = body.user;
return user.name;
```

This client copes without `owner` and still needs `user`. The place in the response decides it: the test is of `body.owner`, and the read after it is of `body.user.name`. After `const shown = body.data ?? body`, a read of `shown.name` can be at two places. A test of `shown.name` covers both, and a test of `body.name` covers only the place in `body`.

A test doesn't help a client that throws when the field is missing. After a server renames `user`, this one throws on every response:

```ts
if (!body.user) {
  throw new Error("No user.");
}
return body.user.name;
```

`throwsWithout` asks the adapter whether a missing value ends in a throw, in an arm of the test or in the code after it, and `thrownWithoutAt` lists those members on the read. `readShapeOf` gets the branch along with its reads. A branch that returns needs the members it throws without. A branch that ends in a throw doesn't: most code for a 400 throws with the server's message when there is one, and with its own when there isn't. In Go a failure is a returned error, so the adapter sets `mayReturnFailure` on a branch that returns one, and the rule reads it as a throw.

The two things a test can rule out are kept apart. `body.error !== null` is true for `{}`, and `"error" in body` is true for `{ error: null }`.

A comparison with a value, such as `body.code === "LIMIT"`, isn't a test of whether the field is there. A server that renames `code` breaks that client without an error, so a field with no other test is still needed. In a ternary or an `&&` it's optional, because there any read inside the test counts as asking for the field. suss can't always read a test: when `isReady(body.error)` in an `if` calls a function it has no source for, the read after it is still needed.

An environment read uses the same reader to decide whether the program works without the variable.

## A variable the code only compares

```ts
const usesS3 = process.env.STORAGE === "s3";

if (!usesS3) {
  throw new Error("only s3 is supported");
}
```

A program needs a variable when it fails without it. Here `STORAGE` is only compared with a fixed value, so the extractor works out which way the comparison goes when the variable is missing, and looks at what runs there. This program throws, so it needs the variable. Without the throw it wouldn't.

`comparedWhenMissing` works out the comparison, and `isSafeUse` decides whether the program goes on. An adapter only says how its language writes a comparison, a throw and a failing exit, and which value a missing variable has. That is `""` in Go.

The result is followed through up to three names in the file, such as `usesS3` above. `keptOutcome` gives the other uses of a name. It returns null when the result goes into a field or out of the function that returns it, and then the variable counts as one the program can do without. So suss misses a failure that comes from the result there, even in the same file. The Ruby adapter counts an instance variable such as `@on` as a name, and looks for its uses in the class around it. An exported name is followed in its own file, and a failure in a file that imports it is missed.

An exit that the program reaches whichever way the test goes doesn't count as a failure, and neither does one behind a second test, which may fail over something else.

## Extraction cache

A second run over an unchanged repository returns the first run's summaries from disk, and a run after an edit re-extracts only the files the edit can affect. The TypeScript adapter keeps the cache in `.suss/cache/` beside the tsconfig, or in the walked directory when there is no tsconfig or a run reads only part of one, and turns it off for a project the caller supplied. `--no-cache` skips it for one run. In a git repository that directory is the one in the main checkout, at the same place, so every worktree of the repository uses one cache. "Worktrees share one cache" below says how. The rest of this section describes the design.

The Python and Ruby adapters keep the same on-disk cache, rooted at `.suss/cache/` beside the project root, and placed the same way in a worktree. Neither has a config file of its own to guard an entry the way the TypeScript adapter's tsconfig does, so their key depends on the walked file list, the packs digest and the run options. The files a pack reads without walking, such as Rails' routes, are part of the key through `discoveryInputs`. Both store a record per file in the root's `meta`: what the file's discovery found and what it depended on, and what the walk found for each function written in the file. After an edit they parse every file and emit every fact again, replay the records whose dependencies did not change, and re-extract the rest. The DESIGN.md of `@suss/resolution`, under "What a piece of work depended on", says how a record's dependencies are worked out, including after a file is added or removed. `plan` lists the added files apart from the changed ones for that.

### The key

A run can only read an entry if it agrees with the run that wrote it on everything that changes what extraction produces. The name of the entry directory is a hash of these inputs:

- the cache schema version
- the adapter version, plus the adapter's code hash
- each pack's name, declared version, code hash and config digest
- the project files the packs read off disk
- the run options that change output, stamped by `extractionConfigStamp` for all three adapters: `gapHandling` everywhere, `includeReachable` for TypeScript, and for Python and Ruby the directories their stored ids and paths are measured from, plus Python's import roots
- the config path the adapter supplies (the TypeScript adapter's tsconfig)
- for TypeScript, the compiler's version and the options it works out from the tsconfig and every config that one extends

The TypeScript adapter measures ids and paths after the cache, on the way out, so its project root and workspace name stay out of the key.

A code hash starts at the adapter's bundle or the pack's entry file and follows the import statements in the built files into every `@suss` package they load, and into every chunk the bundler split out. The adapter reaches the value evaluator, the resolution rules and the datalog engine this way, and a pack reaches the compiler for its declarations. Rebuilding any of them changes the key, the same as editing the adapter does. Each package is resolved from the file that imports it, with the export conditions of that import, so the hash covers the build the process loaded. A process reads each file once and shares what it found between the adapter and its packs. The CLI folds the code hash into a pack's version when it loads the pack. A caller that hands packs to an adapter directly has only the version the pack declares, and most packs declare none.

A pack can read project files that no walk ever sees. aws-lambda reads the SAM template that lists which handlers exist. A `packageExports` pattern reads the `package.json` whose `exports` map decides which files are on a package's boundary. Editing one of those changes what the run produces while every source file hashes the same. So a pack lists those files under `discoveryInputs`, and the key includes their paths and their content. Which files they are depends on the files the run walks, so this part of the key is computed per run, after the file list is read and before the lookup. Inside the entry, a stamp for the config path and a stamp for each project file guard the rest. A run built from source, without a bundle, has no code hash and does not use the cache at all.

### Whole reuse, then per-file reuse

The fast path compares stats alone. If the config path and every file have the same mtime and size, the previous summaries come back with no parsing and no hashing. Every adapter stores summaries before their wrappers are composed, because a route's wrappers depend on the whole run and a stored route has to stay reusable on its own. Each one composes on the way out of every path, a hit included, so a warm run returns what a cold run does. The Python and Ruby adapters also keep each file's summaries in its record as they stood before the passes over the whole run, which a partial run runs again over the merged list. When stats changed, the run hashes the content of the files that changed, and a touch that changed nothing becomes a hit. When content did change, the per-file layer takes over. For every walked file, the manifest records which summaries its walk produced, wherever those summaries' functions live, and which other files that walk read. A file whose own hash and recorded reads are all unchanged gets its summaries served from the manifest. Everything else is re-extracted with the full project loaded, and the results are merged. The TypeScript adapter sorts the merged list by file and then by where each summary starts in it, and sorts a cold run's list the same way, so a partial run writes the same order a cold run does.

An adapter that can't replay part of a run calls `wholeRun`. It returns the last run's summaries when nothing changed, and any edit makes the adapter read the project again. The Go and Rust adapters do this. Go's go.mod and go.work files count as files of the run, and so do Rust's Cargo.toml and Cargo.lock files. A run that couldn't read some file isn't kept.

The stamps a manifest records come from the stat the lookup takes, before the adapter reads any file, the way git records the stat it took before hashing a file. A write after that stat moves the stamp the next run sees, so the next run reads the file again. Taking the stamps at the write instead would pair a file edited during the run with summaries of its old text, and every later run would serve them. A kept TypeScript project read its files at an earlier refresh, so the adapter compares them with the disk again after the lookup.

A stat cannot tell apart two writes in the same tick of the file system's clock when the size stays the same, and Linux stamps files from a clock that ticks every few milliseconds. So a file whose mtime or status change time is within two seconds of the run's start is hashed at the lookup, before the adapter reads it, and its entry is marked with `verifyHash`. The next lookup compares that hash even when the stamp matches. This costs a hash of each file changed in the two seconds before a run. A file whose stat moved between the lookup and the manifest write is left out of the manifest's file list. The next run finds a file the entry never recorded, which misses the lookup like any added file and counts as changed in the plan, so neither needs a special case. A config file that moved the same way is recorded with no stamp, and the next lookup misses as it does on a config change. The TypeScript refresh applies the same two-second rule to the stamps it trusts.

A walk can also read a file the run doesn't walk, such as the `package.json` that says which version of Express the project uses. The manifest lists those under `outside`, each with a stamp. When one changes, the lookup misses and the plan re-extracts the files whose records list it. One that is gone counts as removed, the way a walked file does, because an import that led to it can lead to another file now. Which files they are is only known once the walk is done, so they are stamped at the write, and one that changed after the run started is entered as changed. Files under `node_modules` are left out, since installed packages are compared another way, described below.

Some of what a run reads belongs to no one result. The Next.js pack lists `public/` and looks for route files the tsconfig leaves out, and what it finds goes on every route. A GraphQL query can spread a fragment from a `.graphql` file that no import leads to, so the TypeScript adapter reads the ones beside the source files. An adapter reads those through a `RunReads` and hands it over as `readByRun`. Its files are stamped under `outside`. Each folder it listed is kept as a glob, such as `public/*`, with a hash of the names the run saw, and every lookup lists the folder again to compare. A change to one makes a partial run, where the adapter reads them all again and keeps the results it stored. Only the TypeScript adapter does this so far. The Ruby one also reads `public/`, and a file added there goes unnoticed while no source file changes.

A type can also come from an installed package, and an install changes no file of the project. So an adapter hands over the package names its files import and the folders those files are in (`packages`). The TypeScript adapter takes both from the program, the imports inside installed declarations included. The manifest keeps them with a hash of the `package.json` of each package they lead to. Every lookup finds the packages again the way Node does, through nested copies and through the links pnpm makes, and compares the hash. A package that wasn't installed is in the list too, so installing it later changes the hash. After such a change the run reuses nothing, because a type can reach any summary. A package that no file asks for isn't in the list and costs nothing.

This compares every package each time and doesn't look at what the package manager wrote about the last install. Reading each `package.json` took 1 ms for 63 packages, 15 ms for a small pnpm project, and about 60 ms with 6,600 folders to look from. A package installed again under the same version isn't noticed, and neither is an edit inside `node_modules`.

A write between two runs that keeps the size and puts back an mtime more than two seconds old still goes unnoticed, as it does in any cache that trusts a stat. During a run the status change time catches it, since nothing can put that back.

### What "which other files" means

Cross-file reads are recorded from several directions at once:

- The files the walked file references directly, which covers the types and helpers it imports itself. Recording the whole import closure was measured and rejected. On a repository with import cycles through its app module, one edited controller invalidated a third of the tree.
- Every file the resolution store walked, hop by hop, while answering a question asked during the file's walk. This covers re-export chains the store followed, and values wired up outside the import graph, such as an injected class constructed in another file.
- The files of every function the reachable closure entered from the file's units, plus one import hop past each, plus what the store returned during those scans.
- The files that could declare a called name and don't. When a TypeScript file calls `store.find` and nothing declares `find`, those are the files that make `store` and declare its class, and the files of the classes it extends.
- The files that say what a called method's object is, whoever declares the method. `cache.get` is a method of `Map` until somebody makes `cache` a client that sends a request, in a file that only a barrel leads to.
- The files that decide a type in the summary. A field written `status: OrderStatus` comes out of the TypeScript checker as three strings, with the name gone, so the adapter follows the written type to each declaration it leads to and stops at packages.
- Export tables read and aliases resolved through the module-exports helpers, wherever the resolution landed.
- The file that claimed a unit this file's walk would otherwise have claimed, since that claim decided what this file's output leaves out.
- The mount prefixes the walk used. On every partial run they are checked again by id against the rebuilt index, so a mount added or changed in a file the router never imports still invalidates its routes.
- The packs that applied to the file. On every partial run they are checked again against the fresh gate, so a barrel that starts re-exporting a framework switches the file back to walked.

Several files can ask the same question. Three routes that send the shared constant `RATE` depend on the same files, and suss works out what `RATE` is once. The TypeScript adapter keeps the files behind such an answer with the answer, and records them again for every file that asks (`readOnce`). The Python and Ruby adapters empty the evaluator before each piece of work instead, so each one asks for itself.

Clients can also share a whole function. When hundreds of them end in `.then(handleResponse)`, the TypeScript adapter reads the body of `handleResponse` once and gives each client its paths (`sharedByUnits`). A client that uses them depends on the file of `handleResponse` and on every file its body was read from. What a client passes beside the response is part of the key, because a test on it becomes a test on the client's own value. The shared paths are in memory for one run and aren't written to the cache. The cache has each client's summary with the paths in it, so a run that reads any of those clients again reads `handleResponse` once more.

A new file can change what an unchanged one imports. `import "./sizes"` doesn't find a file until `sizes.ts` exists, and `sizes.ts` wins over a `sizes/index.ts` that was there before. The manifest keeps every path a file's imports were looked for at and not found (`missingImports`). When a file appears at one of those paths, the importer counts as changed, and so does whatever read it. That includes a file the run doesn't walk, such as a client that gets generated beside the tsconfig's `include`, so every lookup asks the disk whether one of those paths exists now. When a whole folder isn't there, the manifest keeps the folder instead of the paths in it. A file added anywhere else leaves the rest of the entry alone. Paths inside an installed package are left out, and a path inside a linked workspace package is kept by the directory the link leads to.

An import of a workspace package goes through that package's `package.json`, and a change to its `main` or `exports` can send the import to another file. The manifest keeps the `package.json` files each file's imports went through (`importManifests`), including ones the compiler looked for and didn't find. When one changes, the TypeScript adapter resolves those files' imports again. An importer counts as changed only if one of its imports now leads somewhere else, so a new dependency in the root `package.json` doesn't make a run read every file again.

A summary doesn't list the files in the middle of a chain of re-exports when the compiler followed the chain and the store didn't. If `a.ts` re-exports from `b.ts`, and `b.ts` starts to take `Order` from another file, a route that imports `Order` from `a.ts` has no record of `b.ts`. So for each file that exports something it imports, the manifest keeps the statements that do it. When an edit changes them, or an import in them now leads somewhere else, every file that imports through that file counts as changed.

The way back to those files can go through one that the run read and didn't walk, such as a declaration file, a source file the tsconfig doesn't list, or a file that leads to no library a pack asks for. A walked file has its imports and what it passes on in its own record, and the manifest keeps the same two facts about every other project file in `unwalkedFiles`. An edit to one of them makes the next run a partial one, even when no summary was read from it.

A new caller can change what a function does. In `export function get(run) { return run('a'); }`, what runs depends on what each caller passes, and a file that starts calling `get` isn't one the stored result was read from. So when the TypeScript adapter looks for the callers of a file's functions, or for the subclasses of its classes, it records that search among the result's dependencies. On a partial run it follows the imports of every edited, added and removed file, at any depth, and drops each result that looked for the callers of a file it reaches. For an edited or removed file it follows the imports from the stored run too, so a removed call is noticed too. A file whose import now leads somewhere else counts as edited.

One answer needs what every caller passes: whether a call such as `run('a')` is a gap, because no caller passes a function there. The adapter works that out again at the end of every run, from what the stored scan of each function body says it passes, and corrects the summaries it took from the cache.

The environment and the output streams are followed once for the whole run, so their answer isn't tied to one file's walk. The manifest keeps a hash per file of what they reach there (`reachedByFile`). A result read from a file whose hash changed is dropped. The same hash covers what other files add to a file's types with `declare module`. What a project adds to a library's types or to the global scope counts for every file, so the run after the first such declaration reads every file again.

An edit drops these results whether or not it touched a call, since only the file's text is compared.

A file is not cached when one of its summaries takes part in a GraphQL join across the whole run. That happens when a summary has a document label, because schema lifting moves SDL between summaries that share one. It also happens when the summary is an operation, because client stamping writes the project's only client onto every operation. A code-first resolver does not join with anything and stays cacheable. Summaries built by passes over the whole run belong to no file and are recomputed on every partial run. Those passes are wrapper-caller expansion, library env-read markers and schema documents. Units the cache serves are left out of closure emission in the same way a cold run's seeds are, so a re-walked file that reaches a cached unit never duplicates it.

A recognizer-only pack, such as the node runtime pack, turns each exported function into a closure root. Such a root belongs to the file that exports it, the way a discovered unit does, so what it reaches is reused while that file and its recorded reads are unchanged.

### Unit records

Below the file layer, an adapter can keep what it worked out about one unit of its own, such as the calls one function body makes, as a unit record: a key, the file the unit is in, the other files the result rests on, and the result itself, which the cache never reads. `plan` hands back every record whose file and recorded files hash the same, and the adapter uses it in place of redoing the work. The TypeScript closure keeps one record per scanned body, so a partial run scans only bodies in edited files and bodies whose recorded files moved. The adapter writes back the records it used, the ones it made, and every still-valid record the run did not reach, so a later edit elsewhere can use them.

A partial run reads the manifest three times: the lookup, the plan and the write. The lookup parses it, and the plan and the write reuse that parse while the file on disk is still the one it came from. The next run's lookup reads the file again, since another process may have written the entry in between.

A file's record can also list the files it imports, in the order the adapter's loader found them. Where an import resolves depends on the importing file's text and on which files exist, so `plan` hands the lists back for every unchanged file when no file joined or left the set, and none otherwise. The TypeScript loader takes those lists in place of reading and resolving the files again.

### Unread record

Some things are known only to the run that walked the files: a pack's hook that threw, a function suss threw an error on, a file whose exports couldn't be followed, and a registration helper that didn't match any call. The manifest keeps them (`RunUnread`), and every adapter reports them on a run the cache serves as well as on a run that read every file. Python and Ruby return them as `unread` in the project result, beside the summaries. TypeScript's `extractAll` returns only summaries, so the TypeScript adapter hands them to `onRunUnread`, the way it hands over its extraction report. Their paths are stored relative to the checkout, like the rest of the manifest, and a worktree that starts from another checkout's manifest reports its files under its root.

A partial run reports what a full run would. An adapter hears about each throw through the tally's `onHookThrow` and marks every record it's making at that point. A later run doesn't reuse a marked record. It asks the hook again, which throws again or doesn't. A result the adapter keeps and gives out again marks the records that ask for it later too. In Python and Ruby a record is one file's discovery or one function's walk, and only that function is walked again. In TypeScript a record is one walked file, and every file that reaches the function is walked again.

Two TypeScript hooks are asked once for the whole run: a pack's `declare`, which says what the project's helpers are, and `dirs`, which says where its generator writes. Any record can be made from what they give back. When one of them throws, the next run reads every file. A run also reads every file when one of them has thrown by the time it works out what to reuse.

Two other TypeScript hooks say which functions are units: a pack's discovery and its `subUnits`. The function can be in a different file from the one the hook was reading, and a file that calls the function is read differently once it's a unit. A hook that throws doesn't say what it would have claimed, and the adapter can't tell which records to mark. It compares the throws of these two hooks with the ones in the entry instead. When they're the same, the same functions are claimed, and the run reuses what it can. When they differ, it drops what it read and reads every file.

### Skipped files

A caller that sets `skipFailedFiles` gets a run that goes on without a file suss throws an error on. The file goes on `RunUnread.filesSkipped`, and the next run over the cache reads it again. Every adapter does the work it can tie to one file through `SkippedFiles`, which records the file and the first line of the error. Without the option it throws the error again.

A file the system doesn't let suss read, because of its permissions for example, goes on the same list with the cause `notOpened` and the system's reason. Nobody should report that as a bug in suss. An error counts as this only when Node gives it a system error number and it's about the file itself. When a pack's code can't open some other file, that's still a bug in suss.

A folder the system doesn't let suss list goes on the list with the cause `notListed`. Docker leaves one in the repository when a database keeps its files there. An adapter lists a project's folders through `SkippedFiles.entriesIn`, which finds such a folder empty and records it. When git ignores the folder, it isn't recorded, because nobody commits code there. Otherwise every finding about something missing would have low confidence in a project with such a database.

The cache entry doesn't have these folders. Every run lists the project's folders before it looks at the cache, so it finds them again, and `withFoldersSkipped` puts them on the list of a run the cache serves. When suss can list the folder again, the files in it are new files to the cache.

An error in one function doesn't cost the whole file. The TypeScript adapter catches it, goes on with the rest, and puts the function on `RunUnread.functionsUnread` with what is missing: what its body does, or only which functions it calls. The record being made is marked as it is for a hook that throws, so the next run reads the function again. An error that says the machine ran out of memory or open files isn't about the function, and it ends the run. Python and Ruby skip the whole file instead.

An error about the machine always ends the run, such as too many open files or too little memory. The file is there, and a run a minute later could read it.

Python and Ruby state the facts of every file before they ask the rules anything. A file that throws in that stage has stated only some of its facts, so `withoutFailedFiles` starts the run again without it, and other files read as if it weren't there. A file that throws later keeps its facts, because a router it mounts or a base class in it still changes what other files do. The run drops the file's summaries before it links and composes the rest. An error in a step that works on every file together, such as putting the route tables together or composing units, still ends the run.

A file whose exports couldn't be followed counts as changed. A partial run reads it again, and every file that read it. The mark can't do this, because the type checker keeps the answer it gave to the first file that asked, and the failure isn't seen again when others ask.

A partial run skips most of the files that call a helper. The TypeScript adapter keeps the helpers each file's walk matched in that file's record, and counts them again for every file it reuses.

### Where the summaries are kept

An entry directory has a folder for each checkout that wrote it, a folder of shards and a folder of records. Each checkout's folder has its own manifest and index:

```
key-20-04b06afa04ac7344/   the version of the layout, then a hash of the key
  checkouts/5be2a07c…/     one checkout, named by a hash of its root, or local outside git
    manifest.json          file stamps, each walked file's record, and which shard has each file
    index.json             files, boundaries and call spellings, each to units in shards
    stored.json            the shards and records this checkout's last two manifests list
    root.txt               the checkout's root
  shards/3f/3fa9c2….json   one source file's units
  records/8d/8d04e1….json  the adapter's meta for one walked file
```

A summary goes to the shard for its `location.file`. A walked file's `meta` goes to a record of its own, because only a partial run reads it: a hit opens the shards alone. Walked files whose meta is the same share one record, which on a TypeScript project is most of them. The manifest lists, for each shard, where each of its units comes in the run's summary list and which walked files own each one, so a hit gives back the list in the order the run wrote it. A shard keeps each distinct condition and effect once, in a table at its top, and its transitions and gaps refer to them by position. Effects repeat across a file's branches: interning takes trpc's summaries from 194 MB to 167 MB, and directus's from 195 MB to 10 MB. Reading a shard gives back a separate copy for every place a value was interned, because a caller may change one transition's effect.

Shards and records are named by a hash of their own text. A write skips every one that is already there, so a run after an edit writes only the files whose content moved, and the index copies the entries of every shard whose name is unchanged. After the new manifest is in place, the write deletes every shard and record that no checkout's current or previous manifest lists. A reader that opened the previous manifest can still read what it lists. A shard that cannot be read makes the entry a miss, and a shard or record that cannot be read makes a partial plan return null.

Every route has its pack's list of what the app serves beside its routes, and on a large Rails app that list was 24 MB of the 34 MB of shards. The manifest has each pack's list once, and a route in a shard has the pack's name in its place. An edit that only changes the list then leaves the shards alone. Every route read back gets the same object, which the CLI validates and rewrites once, so nobody may change it.

The index maps a boundary, by the label a report prints for it, to the units that serve it or call it, and a callee's spelling to the units with an invocation of it. A unit there is its file's position in `files` and its own position in that file's shard. The index describes the summaries as stored, before wrappers are composed.

A write deletes every entry with an older layout version in its name, or with none, which is how suss 0.42 named them. This suss can't read those, and entries from before version 20 have passwords, tokens and keys in them. An older suss that shares the directory reads its project again and writes a new entry of its own, which the next write of a newer one deletes. The older one doesn't know the new names, so it leaves the new entries alone.

### Worktrees share one cache

Worktrees of one repository contain nearly the same files, so a new worktree, or one switched to another branch, should not extract the whole project again. The cache directory is therefore worked out from the repository, not the checkout: `.suss/cache/` under the main checkout, at the project's path in the repository. With `SUSS_CACHE_DIR` set, the folder under it is named by a hash of the repository's shared git directory and that path. A directory outside git keeps a cache of its own.

What a checkout stores refers to its own files by absolute path: the manifest's file list, the summaries' locations, the paths in the adapter's records, and the config path in the key. So the text of every stored file has the checkout's root replaced by a placeholder on the way to disk, and the reading checkout's root put back on the way in. The root is replaced where it starts a path: written as it is, as the run spells it through a symlink, percent-encoded as in a key on a subclass, and after an escape in JSON text such as the NUL between the parts of an id. Two checkouts with the same files then store the same text, hash it to the same key, and give their shards and records the same names, so they share them. Working on the text covers every field with a path in it, including fields added later. When the project's own code contains a placeholder, as suss's does, it's stored under a placeholder of its own and comes back as it was written.

Each checkout keeps its own manifest and index, because its stamps are its own. A checkout with no manifest yet plans from the newest one another checkout wrote. None of its stamps match, so the plan hashes every file, and each file whose content and recorded reads match is reused. On a public FastAPI app of 659 files, a new worktree's first run takes 0.8 s against 10 s cold, and after a one-line edit it re-extracts 2 files and reuses 657. The config file counts as unchanged when its content hash matches, since a new checkout gives it a new stamp too.

The Python and Ruby adapters hash what each piece of work depended on, and those values include paths. They hash the checkout-relative text, so a replay in another checkout compares like with like.

A write drops the folder of a checkout whose root is gone, as after `git worktree remove`, and keeps the eight most recent checkouts. It deletes only the shards and records that no kept checkout lists. While more than one checkout shares the entry, it also leaves anything written in the last minute, since another checkout may be between writing its shards and writing its manifest.

### A folder in another repository

`suss.json` and a workspace file can list a folder outside the repository, by its path or through a link. suss writes only into the repository it was started for, so `cachePlaceFor` puts the cache of such a folder in the project's own, at `.suss/cache/<hash>/`. That is where `--cache-dir <project>/.suss` puts it, and a read in its own process gets that flag.

The project's own entries and the other folder's don't affect each other. Finding an entry, planning from another checkout's and keeping to the budget all look at `key-<hash>` folders straight in the cache directory they were given, and the folder for another project has no such name. Each has a budget of its own.

A folder the user typed keeps its cache with it, because the user pointed suss there. When a link on the way to it leads out of the repository the link is in, the run goes without a cache and says so, since the path alone doesn't show where it leads. Outside git, the folder suss was started in counts as the repository.

### Known gaps

A TypeScript summary records every project file that decides a type in it, and every file whose functions it followed. When another file assigns a function to a field of an imported object, as in `hooks.book = book`, a cached summary that calls `hooks.book` doesn't notice the assignment. A dependency upgrade under `node_modules` invalidates nothing, because the pack and adapter hashes stand in for knowledge of the libraries. Stage two of #422 closes these gaps by recording what each answer read, per answer.

The code hash follows imports only into `@suss` packages. A new tree-sitter runtime or a replaced grammar file leaves the key as it was until the adapter's own code or version changes with it. A pack from outside suss is hashed through its own files and the `@suss` packages it imports, and the other packages it imports count as libraries here.

Two checkouts writing one entry at the same moment can race. One's cleanup can delete a shard or record that the other's new manifest lists when nothing else listed it, and the other's next run then cannot read it and misses. The race costs a cold run and never serves stale summaries. A project directory that exists in a worktree and not in the main checkout, such as a package added on a branch, gets that directory created in the main checkout, containing only the ignored `.suss`.

A string in the project's code that spells out the checkout's own folder is stored as a path like any other. Another worktree that reuses the summary gets its own folder there.

### What a caller makes from an unchanged run

The entry has the summaries as the adapter made them. The CLI then composes wrappers, links calls, shortens paths and looks for repeated values, which takes about half of a run over an unchanged project. So it keeps the summaries file it wrote, and the next unchanged run copies that file to its output.

The cache only tells the caller which run it has. `onStoredRun` gets a `StoredRun` once an entry is written, and again when a lookup finds that nothing changed. Its `id` is made of the shards and their order, and is the same for two runs only when the adapter would return the same summaries for both. If the caller says that it has what it wants, the summaries aren't read, and the adapter returns an empty list.

The file goes into the checkout's folder in the entry. It counts towards the budget there and is removed with the checkout. An entry is for one set of options, and each checkout keeps one such file in it, because a run that writes a new one removes the older one.

`finishedFile.ts` in the CLI has the key of the file. It covers the run's `id` and everything the CLI's own steps read: its code, the project's own hosts, the commit and the remote of the repository, which files are tests, and where files outside the project are. A pack's options, a file that a pack looked for and a folder it listed are already part of what the lookup compares, so a change in one of them never gets as far as the file.

### Invalidating every entry

The schema version is part of the entry directory's name. A format change therefore makes every old entry unreachable, so it is never misread, and the eviction pass deletes it in time.

### Keeping the cache to a size

A cache directory keeps 1 GiB unless `SUSS_CACHE_MAX_MB` sets another budget. After every write, `keepWithinBudget` takes each checkout of each entry, most recently used first, and counts the bytes keeping it adds: its own folder, and the shards and records its manifests list that a more recently used checkout of the same entry did not. The first checkout that would take the total past the budget is removed, and so is every checkout used less recently. A checkout whose worktree is gone is removed whatever the total. The writing checkout always stays, so a project larger than the budget still keeps its own entry.

A checkout's folder time says when it was last used: a write renames its manifest into it, and a hit touches it. An entry an older layout wrote, with no checkout folders, counts as one checkout of its whole size. An entry that lost a checkout deletes the shards and records none of its remaining checkouts lists, waiting `SHARED_GRACE_MS` on new ones in case another process is writing to it, and an entry left with no checkout is deleted.

suss doesn't make links in the cache, so what is behind one isn't the cache's to change. The cleanup leaves an entry with a linked folder as it is, and a run whose own entry has one goes without the cache. On the way to the cache, at `.suss` or `.suss/cache`, a link is followed as long as it stays in the repository. `linkedFolders.ts` has both checks.

A folder the system won't let suss look into counts as a link in both, because there could be one in it. The run goes on without the cache, and the cleanup leaves the entry as it is. An error about the machine, such as too many open files, still ends the run, since it doesn't say anything about the folder.

Counting each checkout on its own lets many worktrees of one repository share an entry, each keeping the shards it reads, and lets a pair of builds alternate without either losing its entry, as long as both fit.

## Loading a tree-sitter grammar

An adapter that parses through web-tree-sitter loads its grammar with `treeSitterGrammar`, which parses straight into the tree `copyAndFree` makes:

```ts
import { treeSitterGrammar } from "@suss/extractor";

const GO = treeSitterGrammar({
  language: "Go",
  file: "tree-sitter-go.wasm",
  from: import.meta.url,
});

const tree = await GO.parse(source);
```

The `.wasm` file goes in a `grammar` directory at the adapter package's root, with a `README.md` that says where the file came from and gives its SHA-256, and a `NOTICE` with the grammar's license. The package's `files` field lists `grammar`, so the file ships beside `dist`. The loader looks one directory above the module whose `import.meta.url` it was given. That module has to be directly under `src`, as the Python adapter's `src/parser.ts` is. tsup bundles it into `dist/index.js`, which is also one directory below the package root, so the same path works once the package is installed. A package that also builds CommonJS sets `shims: true` in its tsup config, because `import.meta.url` is empty in a CommonJS bundle without it.

The grammar is compiled the first time something parses with it and kept for the rest of the process, keyed by the file's path, so two modules that name one file compile it once. `preload` compiles it ahead of time for a caller that parses later in synchronous code, through `parseSync`, which throws if nothing has loaded the file yet. A missing file fails the first parse with the path the loader looked in, and every later parse fails the same way. Each parse makes its own parser and deletes it after, so parses running at the same time never share one.

web-tree-sitter is started once per process, by `initTreeSitter`, and every grammar load waits on that one start. web-tree-sitter builds a new WASM module for each `Parser.init` call that starts before an earlier one has finished, and the one that finishes last replaces the module every later parse uses. A grammar compiled under the module it replaced then fails to load into a parser with "Incompatible language version". That happened when a why question loaded the Python and Ruby grammars at once on a busy machine. A start that fails is forgotten, along with any grammar load that was waiting on it, so a process that runs for hours, such as the MCP server, tries again on the next parse. Anything that calls `Parser.init` itself, such as a test that compares against tree-sitter's own nodes, calls `initTreeSitter` instead.

web-tree-sitter is a dependency of this package for the loader, so an adapter that parses through it does not import web-tree-sitter itself. The Go, Python, Ruby and Rust adapters all load their grammars this way.
