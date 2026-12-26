# paths/

This folder lowers a Rust function body into the `StructuredStatement` form that the shared path engine in `@suss/extractor` walks. It then reads the engine's result back as the paths to each place the function ends, and whether each one fails. No pack calls it yet.

```ts
const reading = bodyReadingIn(run, file) ?? NO_NAMES;
const { family, exits, spawned } = rustBodyPaths(fn, reading);
for (const { exit, outcome, paths } of exits) {
  // exit.kind: "return", "try" or "panic"
  // outcome: "succeeds", "fails" or "unsettled", null for a panic
}
```

`lowerRustBody(fn, { terminals })` runs the lowering for a caller that wants paths to other nodes, such as the calls it places effects on. `pathKeyOf(node)` gives the node the lowering keys a node's path on.

## Files

| File | What it does |
|---|---|
| `lowering.ts` | Lowers a body and lists its exits, and gives the node a path is keyed on |
| `matchArms.ts` | Says what each arm of a `match` tests, and which arm runs when no other does |
| `exits.ts` | Reads what a function returns and whether each exit fails |
| `bodyPaths.ts` | Runs the lowering and the engine, and asks the run's facts about a file's names |
| `nameReading.ts` | Reads where a name comes from, and whether the project declares it, from the facts |
| `spawned.ts` | Lists the tasks a function starts with `tokio::spawn` or `std::thread::spawn` |
| `syntax.ts` | Helpers over the tree: a block's statements, a function's own nodes, and where a jump goes |

## What each construct lowers to

Rust writes control flow inside expressions, so the lowering goes into any expression that has a branch, a jump or a block inside it, and lowers its parts in the order Rust runs them. An expression with none of those is one opaque statement.

| Rust | Lowers to |
|---|---|
| The tail expression of a function that returns a value | An exit with `exit: "return"`, of kind `return`, keyed on the tail expression |
| A tail `if` with an `else`, a tail `match`, a tail block | The same, for the tail of each arm, all the way down |
| A tail `loop` | The loop, then a return keyed on the loop, for the value its `break` hands back |
| The tail of a function with no return type, or one returning `()` or `!` | Nothing. Its paths run off the end of the body |
| `return v` | An exit of kind `return`. `return match ..` and `return if ..` return from each arm, the way a tail does |
| `expr?` | `expr`, then an `if` on `expr failed` whose body is an exit with `exit: "return"`, of kind `try`, keyed on the `?`. The paths past it have the negated condition, with source `earlyReturn` |
| `panic!`, `unreachable!`, `todo!`, `unimplemented!`, with any path before the name | An exit with `exit: "throw"`, of kind `panic`, wherever it is written |
| `.unwrap()`, `.expect(..)` | An opaque statement. `rustBodyPaths` lists them in `unwraps` |
| `if c { .. } else { .. }`, `else if` | An `if` on `c`, with an `if` in the else arm |
| `#[cfg(a)] x; #[cfg(not(a))] y;` | An `if` on `cfg(a)`, with `y` in the else arm since every build runs one of the two. A statement with a `cfg` and no such neighbor is an `if` with no else. Either one can be the block's tail |
| `if let P = v { .. }` | An `if` on `v matches P`. A chain reads `v matches P && c` |
| `let P = v else { .. };` | `v`, then an `if` on `!(v matches P)` whose body is the else block |
| `match v { .. }` | `v`, then a `switch` with one group per arm. Every group has `hasTrailingBreak: true` |
| An arm `1 \| 2 =>` | A group whose condition reads `v == 1 \|\| v == 2`. Any other pattern reads `v matches P`, and a guard adds `&& guard` |
| An arm after one that could match the same value | Its condition starts with the negation of that arm, such as `!(v matches Ok(n) && n > 9) && v matches Ok(n)`. An or-pattern after it goes in parentheses |
| `_ =>`, or a name such as `other =>`, with no guard | The group that runs when no other does. The arms after it never run and are left out |
| A match with no such arm | The last arm is that group when it has no guard, since Rust rejects a match that leaves a value unmatched |
| `while c { .. }`, `while let P = v { .. }`, `for p in it { .. }` | The condition or the iterator, then a `loop` |
| `loop { .. }` | A `loop`. When no `break` leaves it, the path ends after it |
| `break`, `continue`, labeled or not | An exit with `exit: "break"` or `"continue"` |
| `break` out of a loop from inside a `match` | An exit with `exit: "continue"`. The engine reads a `break` in a switch group as ending the switch, and both end the path in the loop's body |
| `break 'label` out of a labeled block | The paths through the function are not read |
| `a && b`, `a \|\| b` with a branch or a jump in `b` | `a`, then an `if` on `a` whose then arm or else arm runs `b` |
| `x.await` | Part of the expression it is in. An `await` does not branch |
| A closure, an `async` block | Part of the expression it is in. Each is a function of its own, so a `return` or a `?` in one ends only that one |
| A macro call whose arguments have a `?`, a `return`, a `break` or a `continue` | The paths through the function are not read, since a macro's arguments are tokens and the lowering cannot see where these go. A `?` before a value, as in `info!(id = ?id)`, is how a logging macro prints, and does not count |
| Anything else | An opaque statement |

A path to a node written after a `?`, or after an `if` with an arm that returns, has the conditions under which the code before it did not return. `pathKeyOf` keys a node on the statement it is in, or on the part of a branch it is written in: an `if`'s condition, a match's value, a match arm's pattern or value, a `for`'s iterator, the operand of a `?`, or the value of a `let .. else`. A key that runs after a branch in its own expression is placed after the branch, so a call such as `save(check(x)?)` has the condition that the `?` did not return, and `check(x)` does not.

## Whether a return fails

`returnFamilyOf` reads the declared return type through the name facts, so an alias such as `type AppResult<T> = Result<T, AppError>` declared in another module is a `Result`.

| Return type | Family |
|---|---|
| None on a `fn`, `()` or `!` | `unit` |
| A path whose name, or the name it comes from, is `Result` or `Option` | `result` or `option`. This covers `anyhow::Result` and `std::io::Result` |
| Any other name the facts place, a reference, a tuple, a primitive | `other` |
| `Self` in an impl block | The family of the type the impl is for, so `-> Self` in an impl for `Option<T>` is `option` |
| `impl Trait`, `dyn Trait`, `Self` in a trait, or a name the facts cannot place | `unknown` |
| None on a closure or an `async` block | `unknown` |

| Exit | Outcome |
|---|---|
| A `?` | fails |
| Any return in a `unit` or `other` function | succeeds |
| `Err(..)` or `None`, as the standard library's variants | fails |
| `Ok(..)` or `Some(..)` | succeeds |
| Anything else, such as `compute(row)` or a variable | unsettled |
| A panic | null, since it is a throw |

A variant is read through `wantedNameOrigin`, so `Result::Err(..)` and `std::result::Result::Err(..)` count, and a project's own enum variant called `Err` does not. A function that returns neither a `Result` nor an `Option` succeeds on every return whatever a variant name was read as, which covers a variant brought in by a `use Enum::*` inside a function body, which the name facts do not read.

`bodyReadingIn(run, file)` asks the rules about every name in the file the readers want, in one question: each `Ok`, `Err`, `Some`, `None` and spawn function written, and each declared return type. The rules then run once per file. The reading it returns is the facts and the file, and `originsOf` and `isDeclared` read a name through it.

## Spawned tasks

A task started with `tokio::spawn`, `tokio::task::spawn`, `spawn_local`, `spawn_blocking`, `std::thread::spawn`, `async_std::task::spawn` or `actix_rt::spawn` runs outside the request or job the function serves, so its calls are not effects of the function's paths. The spawn function is read through the name facts, so a project function called `spawn` is an ordinary call. `spawnedCallAt` says whether a node runs in a spawned task.

## What is not read yet

- After a `loop` that only a `break` leaves, the path past the loop has the conditions from before the loop, without the condition the `break` was under. The engine continues every loop that way.
- A `break` out of a labeled block, a `?` or a jump in a match guard, and a `?` or a jump in a macro's arguments give up on the whole function. The exits in a guard are still listed, each under the opaque condition.
- A `#[cfg(..)]` on a match arm is not read, so an arm compiled only for tests or for one feature is lowered as if every build had it. The arms after a catch-all are left out, which drops a `#[cfg(test)] _ =>` arm written after a `#[cfg(not(test))] _ =>` one.
- The tail of a closure with no return type is read as returned, even when its value is `()`, unless it is an assignment, a `while` or a `for`.
- A library macro that returns, such as anyhow's `bail!` and `ensure!`, is an ordinary call. The path goes on past it, without the condition that it did not return.
- A returned value built by a library, such as `anyhow!(..).into()`, is unsettled. `Err(anyhow!(..))` fails.
- A variant or a spawn function renamed by `use .. as`, such as `use tokio::spawn as start`, is not read as one. The readers ask the facts only about a name whose last segment is `Ok`, `Err`, `Some`, `None` or a spawn function's, since each other name would run the rules again.
