# paths/

This folder lowers a Go function body into the `StructuredStatement` form that the shared path engine in `@suss/extractor` walks. It then reads the engine's result back as the paths to each place the function ends, and for a return, whether it hands back a non-nil error. No pack calls it yet.

```ts
const reading = bodyReadingIn(run, file);
const { exits, deferred, spawned } = goBodyPaths(fn, reading);
for (const { exit, paths } of exits) {
  // exit.kind: "return", "panic", "fatal" or "processExit"
  // paths[i].conditions, and paths[i].outcome for a return
}
```

`lowerGoBody(fn, { terminals })` runs the lowering without the exits, for a caller that wants paths to other statements, such as the calls it places effects on. `pathKeyOf(node)` gives the statement or header the lowering keys a node's path on.

## Files

| File | What it does |
|---|---|
| `lowering.ts` | Lowers a body, and gives the node a path is keyed on |
| `exits.ts` | Finds a function's exits, and reads whether a return fails on a path |
| `bodyPaths.ts` | Runs the lowering and the engine, adds the paths a `goto` takes, and gives each path its conditions as predicates in `unitConditions` |
| `predicates.ts` | Reads a condition as a predicate the checker can compare, such as `resp.StatusCode == http.StatusNotFound` as a test of 404 |
| `deferred.ts` | Lists deferred calls, orders their effects, and finds a deferred `recover()` |
| `spawned.ts` | Lists the calls a `go` statement starts |
| `syntax.ts` | Helpers over the tree: a body's statements, and where a jump goes |

## What each construct lowers to

| Go | Lowers to |
|---|---|
| `return` | An exit with `exit: "return"` |
| `panic(v)`, the built-in, and `log.Panic`, `log.Panicf`, `log.Panicln` | An exit with `exit: "throw"`, of kind `panic` |
| `log.Fatal`, `log.Fatalf`, `log.Fatalln` | An exit with `exit: "throw"`, of kind `fatal`. The process ends with code 1 |
| `os.Exit(n)` | An exit with `exit: "throw"`, of kind `processExit`, with `n` as its code |
| `if init; cond { .. } else { .. }` | An opaque statement for `init`, then an `if` on `cond` |
| `else if` | An `if` in the else arm |
| `switch tag { case a, b: .. }` | A `switch` with one group per case, whose condition reads `tag == a \|\| tag == b`. Every group has `hasTrailingBreak: true`, and the default group goes last |
| `switch { case x > 0: .. }`, with no tag | An else-if chain over the cases, with the default's body as the last else |
| `switch init; tag { .. }` | An opaque statement for `init`, then the switch |
| `fallthrough` | The case that ends in it gets the next case's statements appended |
| `switch v := x.(type) { case *NotFound: .. }` | A `switch` whose conditions read `x is *NotFound` |
| `select` with a default | A `switch` with one opaque condition per case, and the default last |
| `select` without a default | The same, with the last case as the group that runs when no earlier case did |
| `select {}` | The end of the path |
| `for cond { .. }`, `for i := 0; i < n; i++ { .. }`, `for k, v := range m { .. }` | A `loop` on the header, after an opaque statement for a three-part loop's initializer |
| `for { .. }` | A `loop`. When no `break` leaves it, the path ends after it |
| `break`, `continue` | An exit with `exit: "break"` or `"continue"`, aimed at the statement Go aims it at |
| `break` in a switch or select case | The end of that case. The statements after it in the case are left off that path |
| `break L` or `continue L` | The same, aimed at the statement labeled `L` |
| `goto L` | The end of the path. Every exit at or past `L` gets an extra opaque path |
| `L: stmt` | `stmt` |
| `{ .. }`, a block | Its statements, in line with the ones around it |
| `defer f(x)`, `go f(x)` | An opaque statement. `deferred.ts` and `spawned.ts` list the calls |
| `ch <- v`, `v := <-ch` | An opaque statement |
| `func(..) { .. }`, a function literal | Part of the statement it is written in. Its returns are its own |
| Anything else | An opaque statement |

Only the language's `panic` and the standard library's `log` and `os` count as exits. A `panic` the function declares, or a project package named `log` with a `Fatal` function, is an ordinary call. `log.Panic` and the `Fatal` methods of other logging libraries are ordinary calls too.

## Whether a return fails

A return fails when the function's last result is the built-in `error` and the return hands back a non-nil one there. `returnOutcomeOn` reads the returned error like this:

| Returned error | Outcome |
|---|---|
| `nil` | succeeds |
| `errors.New(..)` or `fmt.Errorf(..)` from the standard library | fails |
| A name, such as `err` | fails on a path whose nearest test of that name found it `!= nil`, succeeds where it found it `== nil`, and is unsettled on a path without a test of it. It is unsettled too when the source assigns the name again between the test and the return |
| A bare `return` with named results | the same, for the last result's name |
| A call that returns all the results, as in `return f()` | unsettled |
| Anything else, such as a sentinel `ErrNotFound` or `&MyError{..}` | unsettled |
| Any return in a function whose last result is not `error` | succeeds |

The test of a name is read from the facts. A comparison has a `comparesWith` row keyed on its node, and `nil` has a `placeholderValue` row. The name is matched by its value key, so `err` declared again by `if err := f(); err != nil` is a different name from the `err` before it. When `a && b` is true, both sides are true, and when `a || b` is false, both sides are false, so a nil test on either side counts in those two cases. `!` flips the test.

## Choices the engine shaped

The engine reads a `switch` group the way C does, and Go's control flow differs in a few places. Each row below says how the lowering bridges the gap.

| Go | What the engine does | What the lowering does |
|---|---|---|
| A `break` before the end of a case | Throws, since it reads a break in a group as one that cannot be followed | Writes the rest of the case into each arm of the `if` the break is in, so the arm that breaks drops it. This is exact |
| A `break` that ends a switch from inside a loop in its case | The same | Gives up on the function, and gives each exit one opaque path |
| `break L` from a switch to the loop around it | Reads it as ending the switch | Lowers it as a `continue`. The engine treats both alike once they reach the loop |
| `fallthrough` into a case with statements | Throws | Appends the next case's statements to the case. This is exact |
| A default written before other cases | Gives the default the negation of the cases before it | Moves the default last, since Go tests every case before taking it |
| `select` without a default | Adds a path on which no case ran | Makes the last case the one that runs when no earlier case did, since the select waits until one does |
| `goto` | Has no jump to a label | Ends the path at the `goto`, and adds an opaque path to every exit at or past the label. When a loop encloses the label, the region starts at the outermost one, since the loop runs its body again |

## Deferred calls and recover

A deferred call runs as the function leaves, on every path that ran its `defer`, last deferred first. The lowering reads `defer` as an ordinary statement, so the deferred call does not branch the path. A caller that places effects places a deferred call's effects at the `defer` statement, so they fire only on paths that ran it, and sets `deferredOrder` on their site. `effectsFiringOn` then puts the path's own effects first and the deferred calls' after them in reverse. A path that ends the process with `log.Fatal` or `os.Exit` runs none of them. A `defer` inside a loop runs once per iteration, which the order does not count.

A deferred function that calls `recover()` can stop a panic, and then the function returns from wherever its deferred functions leave it. `goBodyPaths` records the first such call in `recovers`, whether it defers a literal or a function declared elsewhere, which it follows through `wantedResolves`. A reader should not follow a recovering function's panics.

## Goroutines

A `go` statement starts its call outside the request or job the function serves. The calls in it are not effects of the function's paths, but its arguments are evaluated on the path. `spawnedCallAt` tells the two apart.

## What is not read yet

- After a `for { .. }` that only a `break` leaves, the path past the loop has the conditions from before the loop, without the condition the `break` was under. The engine continues every loop that way.
- An error built by a library outside the standard library, such as `echo.NewHTTPError(..)` or `New` from `github.com/pkg/errors`, and a sentinel such as `ErrNotFound`, are unsettled, though each fails on every path. A pack that lists a library's error constructors would settle them.
- The `Fatal` methods of other logging libraries are ordinary calls.
- An assignment to `err` inside a function literal, between the test and the return, is not seen.
