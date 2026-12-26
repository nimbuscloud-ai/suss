# values/

This folder tells `@suss/values` how Rust code computes a value, so a route path, a status or a URL reads the same whichever way the code builds it. The engine runs a function's statements up to the expression asked about. A name declared outside the function, a field and a call it can't follow are read through the facts in `facts/`.

```ts
bindRustEvaluator(db, { files });           // once per project, after the facts
evaluatedValue(node, db);                   // the abstract value at node
stringValueOf(node, db);                    // its one string, or null
```

Without a bound project, a node is read with what its own function writes, and every name from outside it is a hole.

## Files

| File | What it does |
|---|---|
| `evaluator.ts` | Binds a project's files and facts, and looks up through them what the engine asks about names, fields and calls |
| `lowering.ts` | The `Lowering` the engine runs: which calls it can follow, which only read their arguments, and which names a closure writes |
| `expressions.ts` | Each Rust expression as one of the engine's expression kinds |
| `statements.ts` | Each Rust statement as one of the engine's statement kinds, with `if`, `match` and blocks that give a value written as statements |
| `patterns.ts` | A pattern as a test of whether a value matches, and the names it binds |
| `sites.ts` | Where a node is in its function, and a function's parameters and body |
| `nodes.ts` | The made-up nodes the lowering gives the engine where one Rust construct is several of its steps |
| `rows.ts` | What the operators and the standard library calls do to a value |
| `httpStatus.ts` | The http crate's `StatusCode` constants, and the paths that type is imported under |
| `variants.ts` | The field names a variant or a struct value keeps each field under |
| `macros.ts` | `format!`, `concat!` and `vec!` as their parts, and the node a fact's span is in a macro's tokens |
| `truthiness.ts` | Rust's rule for a condition: only `true` and `false` settle one |

## Forms

| Rust | Value |
|---|---|
| `"/a"`, `404`, `true`, `-1` | The literal |
| `a + b` | A sum of two numbers, and a string with another after it otherwise |
| `==`, `!=`, `<` and the other comparisons, `&&`, `\|\|`, `!` | True, false, or unknown when an operand is |
| `format!("{}/x/{id}", base)`, `concat!("/a", 1)` | A string with a hole for each part nothing settles |
| `String::from(s)`, `s.to_string()`, `s.to_owned()`, `s.into()`, `&s`, `*s` | The value of `s`. `n.to_string()` on a number gives its text |
| `Path::new(p).join("x")`, `PathBuf::from(p)` | A path join, where a part starting with `/` replaces what came before |
| `base.join("x")` on a string starting with a scheme, `Url::parse(u)` | A URL join by the URL rules, as an `Ok` |
| `StatusCode::NOT_FOUND` from `http`, `axum::http`, `hyper`, `reqwest` or `actix_web::http` | Its number, 404 |
| `StatusCode::from_u16(404)` | An `Ok` of 404, for a number from 100 to 999 |
| `Method::PUT` from the same crates | Its text, `PUT` |
| `if c { a } else { b }`, `match x { .. }` | Each arm's value, joined, and only the arm a settled test takes |
| `#[cfg(a)] let x = 1; #[cfg(not(a))] let x = 2;` | 1 and 2, joined, and the same for a value a block or a function gives. One only a test build runs is left out |
| `Ok(x)`, `Err(e)`, `Some(x)`, `None` | A value of that variant, with `x` as its field `0` |
| `x?`, `x.unwrap()`, `x.expect(..)` | The value inside the `Ok` or `Some` side. An `Err` or a `None` gives nothing |
| `x.unwrap_or(d)`, `x.unwrap_or_else(\|\| d)`, `x.unwrap_or_default()` | The value inside, `d`, or both, by which variants `x` can be |
| `x.map_err(..)`, `x.ok_or(..)`, `x.context(..)` | The same value inside, with the error side unknown |
| `AppError::Database(e)`, `Point { x, y }`, `Wrapped(4, "four")` | A value of that variant or struct, with each field under its name |
| `match self { AppError::NotFound => .., AppError::Database(_) => .. }` | On a value settled to one variant, that one arm |
| `x.method(a)` for a method the facts settle | The method run with `x` as `self` |
| `const`, `static` | Its value, through the facts. One only a test build has gives nothing to code outside the tests |

## Patterns

A `match` is a chain of `if`s, one per arm, whose test is the arm's pattern. The last arm needs no test, since a `match` covers every value. A pattern's test is true, false or unknown:

| Pattern | Test |
|---|---|
| `_`, a lowercase name | Always true, and a name binds the value |
| `AppError::NotFound`, `NotFound` | Whether the value is that variant |
| `AppError::Database(e)`, `Point { x, .. }` | Its variant, and each part's own test, with each name bound to its field |
| `MAX`, `"/a"`, `404` | `==` |
| `A \| B` | Either test |
| `p if cond` | The pattern's test and the guard |

Rust's naming lints decide what a name in a pattern is: a CamelCase name is a variant or a struct, one in capitals is a constant, and a lowercase one is a binding.

## Limits

- One name is one binding for the whole function, so a `let` that shadows a name inside a block changes it after the block too.
- `x?` on a value that can only be an `Err` reads as the engine's `undefined` rather than nothing.
- A string is a URL when it starts with a scheme such as `https://`. A URL whose start is unknown, such as one read from the environment, is joined as a path.
- A code base that breaks the naming lints, such as a variant written in lowercase, reads that pattern as a binding.
- A function with a loop is not followed, as in every language, and nor is a method the facts can't settle on, such as one called through a trait object.
- A range, a slice and a `box` pattern are tests nobody knows, so both sides of them are kept.
