# macros/

This folder reads what a Rust macro call or attribute writes inside its tokens. Together with `facts/values.ts`, which reads ordinary expressions, it states the facts the shared rules use for one file's values, calls, macros and attributes. `serde.ts`, next to this folder, reads the JSON shape a type with a serde derive writes and reads.

```ts
const { macros } = emitExpressionFacts({
  db,
  path: "src/orders.rs",
  root: tree.rootNode,
  inTests: false,
  macros: [{ path: ["serde_json::json", "json"], form: "jsonBody" }],
});
// macros[i]: { of: "macro" | "attribute", key, path, form, reason? }

const shapes = serdeShapes(structItem, findType);
// shapes: { serialized, deserialized, unread } or null without a serde derive
```

Load the grammar with `preloadRustGrammar()` first. A macro's tokens are parsed again as Rust while the walk runs, and that parse can't wait for the grammar to load.

## Files

| File | What it does |
|---|---|
| `forms.ts` | Decides the form a macro call is read in, and parses its tokens that way |
| `rules.ts` | Reads a project's own `macro_rules!` arms for what each argument is |
| `reparse.ts` | Parses text taken out of the file, and records where it came from so its nodes get file keys |
| `tokens.ts` | Helpers over a token tree: its delimiter, its tokens, its text and its comma groups |
| `format.ts` | Splits a format string into text and holes |
| `json.ts` | Splits a `json!` body into objects, arrays and Rust expressions |
| `attributes.ts` | Lists the attributes in an `#[..]`, opening `cfg_attr`, and parses each one |
| `../facts/values.ts` | States the facts of an expression |
| `../facts/macros.ts` | Walks the file, states the facts of macro calls and attributes, and walks into what their tokens parse as |
| `../facts/macroTargets.ts` | Works out which macro a call goes to, by following its path the way any other path is followed |
| `../facts/literals.ts` | The value a literal writes |
| `../serde.ts` | The JSON shape of a type with a serde derive |

## Keys

A node's key is its file and its span, `src/orders.rs:120-134`, from `facts/keys.ts`. A node parsed from a macro's tokens gets the span of the same text in the file. A value is keyed as what it reads, so `&x`, `&mut x`, `*x`, `(x)`, `x.await` and `f::<T>` have the key of `x` or `f`.

## Expressions

| Rust | Facts |
|---|---|
| `f(x)`, `Client::new()`, `client.get(url)`, `Json(user)` | `call` of the callee as written, `callArg` for each argument, `callArgCount`, `callOutsideTests`, `callOutsideMethod`, and `makesCall` and `bodyCalls` for the function the call is in |
| `Order { id, quantity: 1, ..base }` | A `call` of `Order`, with `holdsProperty` for each field written. `writtenEntryAt` lists the fields in order and then `base` as a spread. The fields written win over base's, though the rows don't say so |
| `(a, b)`, `[a, b]` | `objectValue`, with `holdsProperty` under `0`, `1` and so on |
| `[x; n]` | `objectValue`, with `eachElement` for `x` |
| `m["k"]`, `xs[0]` | `readsEntry` under the written key |
| `m[k]` | `readsKeyed` and `choosesWrittenEntry` |
| `a == b`, `a < b` and the other comparisons | `compares` and `comparesWith`, and a `writtenValue` |
| Any other binary operator, a literal, `()`, a cast, a range, `-x`, `!x` | `writtenValue` |
| `x.unwrap_or(d)`, `x.unwrap_or_else(\|\| d)` | The call, and `fallbackBranch` for the value inside `x` and for `d`. The value inside is a key of its own, the call's key with `#inside` after it, read off `x` the way `x?` is |
| `x.unwrap_or_default()`, `x.unwrap_or_else(make)` | The same, with the call's argument list as the second branch, a `writtenValue` that isn't known further |
| `x?`, `x.unwrap()`, `x.expect(..)` | `readsProperty` of `Ok::0` and of `Some::0` off `x`, so an `Err` or a `None` adds no answer. `unwrap` and `expect` are calls too, with no `writtenValue` |
| `unsafe { x }`, `let w = { ..; x };` | One `fallbackBranch`, to `x` |
| `Ok(x)`, `Err(x)`, `Some(x)`, and `Result::Ok(x)` with the enum written | An `objectValue` with `holdsProperty` of `x` under `Ok::0`, `Err::0` or `Some::0`, and no call |
| `None`, `Option::None` | A `writtenValue` and a `placeholderValue`, the way Python's `None` is. A `None` in a pattern, a `use` or a declaration gets neither |
| `if c { a } else { b }` | A `writtenValue` with a `conditionalBranch` to each branch's value |
| `if c { a }`, without `else` | A `writtenValue` without branches |
| `match x { A => a, _ => b }` | A `writtenValue` with a `conditionalBranch` to each arm's value |
| `\|x\| x + 1`, `async { .. }` | `inlineFn`, `containsFn` from the function it is written in, and `returnsValue` for the value its body ends with. An `async` block gets `func` too |
| `return x`, and the value a `fn` body ends with | `returnsValue` for the function, closure or `async` block it gives back from |

A fallback, `x.unwrap_or(d)` included, is never a `writtenValue` as well, the same as in Python, Ruby and TypeScript. If it were, a name that reads it would get the fallback itself as one more answer, and would settle on nothing. `x?` and `x.unwrap()` aren't either, for the same reason.

An enum variant's fields are stated with the variant's name in front, `Ok::0` or `Database::0`, since two variants of one enum can each have a field `0` and a value can be either one. A pattern written with a path, `Ok(v)` or `Point { x, .. }`, reads each part under both names, the field's own and the one with the path's last name in front. Only one of the two can match: a struct's fields are stated under their own names, and a variant's under the longer ones. So the `Ok(v)` arm of a `match` gets only the value inside an `Ok`.

A branch that ends in `return`, `break`, `continue`, `panic!`, `unreachable!`, `todo!` or `unimplemented!` doesn't give a value and doesn't get a branch row. A `fn` that doesn't declare a return type gives back `()`, and its last expression isn't stated as its value.

The module reader states the name facts: `binds`, `readsProperty`, `func` for a `fn` or a closure, the parameters, and the writes to a field or an entry. DESIGN.md lists them.

## Macro forms

Whoever defines a macro decides what its tokens mean, so the reader needs to be told which form a macro takes. The standard library's macros are listed in `forms.ts`, and a pack lists its library's.

| Form | Tokens read as | Example | Facts |
|---|---|---|---|
| Argument list | The arguments of `f(..)` | `assert_eq!(a, b)` | A `call` of the macro's path, with `callArg` for each argument. `name = value` is a `callKeywordArg` |
| List | The elements of `[..]` | `vec![a, b]` | `objectValue` with `holdsProperty` under each position, keyed on the macro call |
| JSON body | JSON whose values are Rust expressions | `json!({ "id": id, "tags": [t] })` | `objectValue` with `holdsProperty` under each written key. A key the program works out, `[k]: v`, gets `holdsUnderKey` and `computedKeyAt` |
| Items | Items, such as `static` and `fn` | `lazy_static! { static ref ROUTES: Vec<Route> = load(); }` | The facts of each item's expressions |
| Opaque | Not read | `table! { .. }` | A `writtenValue` for the macro call |

The expressions inside a macro's arguments, JSON values and items get their own facts, the same as anywhere else in the file. A macro call inside another macro's tokens is read in its own form.

The names in those expressions get name facts too. `emitExpressionFacts` lists each expression and item it parsed again, and `emitRustFacts` walks each one for names after the file's own walk. A name in `json!({ "id": id })` binds to the `id` of the function around the macro, and so does `{id}` captured in the string of a `format!` or a `format_args!`. A keyword argument's name, the `leg` in `format!("{leg}", leg = 1)`, isn't read as a name. An attribute's arguments aren't either, since the attribute's own macro decides what they mean.

## Standard library macros

These are read without a pack, written bare or through any path that leads out of the project, such as `std::assert_matches::assert_matches!` or `assert_matches::assert_matches!` from the crate of that name. A bare name the project's own `macro_rules!` defines goes to that macro instead.

| Macro | Form | Beside the call |
|---|---|---|
| `format!`, `format_args!` | Argument list | The template the format string writes, with `{}`, `{0}`, `{name}` and `{name}` captured from scope each a hole |
| `concat!` | Argument list | A template: each literal is text, and each other argument a hole |
| `vec!` | List | |
| `thread_local!` | Items | |
| `matches!`, `assert_matches!`, `debug_assert_matches!` | Argument list, of its first argument only | The pattern after it isn't read |
| `print!`, `println!`, `eprint!`, `eprintln!`, `write!`, `writeln!`, `panic!`, `unreachable!`, `todo!`, `unimplemented!`, `assert!`, `assert_eq!`, `assert_ne!`, the `debug_assert` three, `dbg!` | Argument list | |
| `env!`, `option_env!` | Argument list | A call of the macro. Each reads a variable when the crate is compiled. Neither reads the environment at run time |
| `stringify!` | Opaque | Its tokens are text, not code |

A template's holes are the values the format string reads, keyed as those values. When a hole can't be matched to an argument, the call doesn't get a template.

## Pack macros

A pack lists the macros of its library under every path the library lets them be written as:

```ts
macros: [
  { path: ["serde_json::json", "json"], form: "jsonBody" },
  { path: ["lazy_static::lazy_static", "lazy_static"], form: "items" },
]
```

A pack's entry wins over the standard list. The path is matched as written at the call, so a macro brought in under another name with `use .. as ..` needs that name listed too.

## Macros the project defines

A call in parentheses to a `macro_rules!` the project defines in the same crate is read as an argument list, and the macro's arms say what each argument is. Only the arms that take as many arguments as the call writes count, and every definition of the name in the crate counts.

| Every arm takes | The argument is read |
|---|---|
| `$p:pat`, `$p:pat_param` | As a pattern. A path or a constant in it is read, and a name it binds isn't |
| `$t:ty`, `$p:path` | Where a type goes |
| anything else, or the arms disagree | As a value, the same as for a macro no list mentions |

```rust
macro_rules! expect_reply {
    ($value:expr, $want:pat) => { matches!($value, $want) };
}
expect_reply!(reply, Reply::Done(code)) // reads reply and Reply::Done, and no local code
```

A pattern or a type argument isn't an argument of the call, so the call's arguments are its values, counted from 0.

## Macros without a form

A macro no list mentions is read as an argument list when its tokens are in parentheses. Otherwise it stays opaque. When its tokens don't parse in the form it's read in, it stays opaque too. The reader doesn't guess at anything inside an opaque macro.

`emitExpressionFacts` returns one entry for each macro call, and for each attribute other than `cfg` and `name = value`, with the form it was read in, or `opaque` and the reason:

| Reason | Example |
|---|---|
| its tokens have a syntax error | `log!(a ] b)`, with a bracket that doesn't match |
| its tokens don't parse in the form its macro is read in | `info!(user = ?id, "saved")`, where `?id` isn't Rust |
| no pack says how its tokens read, and they aren't in parentheses | `table! { .. }`, `select! { .. }` |
| the standard library reads its tokens as text, not code | `stringify!(..)` |
| a part of its JSON body doesn't parse | `json!({ "id": })` |

## Attributes

| Attribute | Facts |
|---|---|
| `#[test]`, `#[tokio::main]` | `decoratedWith` from the item to the attribute's path |
| `#[instrument(level = "info", skip(db))]` | A `call` of the path with its arguments, `level` a `callKeywordArg`, and `decoratedWith` from the item to the call |
| `#[derive(Debug, Serialize)]` | `decoratedWith` from the item to each trait. The `derive` call isn't stated |
| `#[cfg_attr(feature = "x", derive(Serialize))]` | The attributes inside, read the same way. The condition isn't read here |
| `#[cfg(..)]` | Not stated here. The module reader works out which builds include the item |
| `#[doc = ".."]` and any other `name = value` | Not stated |
| `#[utoipa::path(get, responses((body = Vec<User>)))]` | A `call` with the arguments that parse, `get` here. `Vec<User>` is a type where Rust has a value. A position counts only the arguments that parse |
| An attribute with no argument that parses | `decoratedWith` from the item to the whole attribute, a `writtenValue` |

The item is the next one after the attribute, comments and other attributes skipped. That can be a `fn`, a type, a field, a variant, a parameter or a statement.

## Serde

`serdeShapes(item, find)` gives two shapes for a struct or enum that derives `Serialize` or `Deserialize`: the JSON serde writes, and the JSON serde accepts. A direction the type doesn't derive is null. `find` looks up the type of a `flatten` field. `shapeOfType` gives the shape of one Rust type.

| Rust type | Shape |
|---|---|
| `String`, `&str`, `char` | text |
| `bool` | boolean |
| `i8` to `i128`, `u8` to `u128`, `isize`, `usize` | integer |
| `f32`, `f64` | number |
| `Vec<T>`, `VecDeque<T>`, the sets, `[T; n]`, `&[T]` | array of T |
| `HashMap<K, V>`, `BTreeMap<K, V>` | dictionary of V |
| `Option<T>` | T or null |
| `Box<T>`, `Arc<T>`, `Rc<T>`, `&T`, `Cow<T>` | T |
| `()` | null |
| `serde_json::Value`, a type parameter | unknown |
| Any other name | a reference to the type by name |
| Any other type form, such as a tuple | unknown |

| Item | Shape |
|---|---|
| `struct S { a: T }` | A record |
| `struct S(T);` | T |
| `struct S;` | null |
| `#[serde(transparent)]` | The one field's shape |
| `enum E { A, B(T), C { x: T } }` | Externally tagged, serde's default: `"A"`, `{ "B": T }`, `{ "C": { "x": T } }` |

| Attribute | What it does to the shape |
|---|---|
| `rename = "id"`, `rename(serialize = "a", deserialize = "b")` | Renames the field or variant, in both directions or in one |
| `rename_all = "camelCase"` and the other rules, `rename_all_fields` | Renames each field or variant |
| `alias = "mass"` | The field can be read under either key: both keys become optional, with a `requiredAnyOf` that asks for one of them |
| `default`, on the field or the container | The field can be missing from what is read |
| `Option<T>` without `default` | Can be missing from what is read too, the way serde reads it |
| `skip`, `skip_serializing`, `skip_deserializing` | Leaves the field out of both directions, or out of one |
| `skip_serializing_if = ".."` | The field can be missing from what is written |
| `flatten` | Takes the fields of the flattened type into the record. A flattened `Option` makes each of them optional in both directions, since serde writes none of them for `None`. When `find` can't find the type, the record gets a spread for it, which makes it compare as unknown |
| `deny_unknown_fields`, `bound`, `borrow`, `crate`, `expecting` | They don't change the shape |

| Attribute | Why the type stays unknown |
|---|---|
| `tag`, `content`, `untagged` | The enum is written in another layout, which isn't read yet |
| `with`, `serialize_with`, `deserialize_with` on any field | A function written elsewhere decides the field's JSON |
| `from`, `try_from`, `into`, `remote` | Another type decides the JSON |
| `#[serde_as]`, `#[skip_serializing_none]` | serde_with rewrites the fields' attributes before serde reads them |
| A word this table doesn't list | Unknown to the reader |

An unknown type has both shapes `unknown`, and `unread` lists the attributes that made it so. A rule that compares a field against an unknown shape can't claim the field is missing.

## Limitations

- `Ok`, `Err`, `Some` and `None` are always taken as the prelude's. A file that declares its own `Ok`, or imports another enum's variants with `use Status::*`, means something else by the name, and its `Ok(x)` should be a call.
- `x?` reads only an `Ok` or a `Some` that x is written as. When x is a call into a library, or anything else whose value isn't one of those, the `?` comes to nothing, where it used to come to x itself. A pack that says what a library call gives back has to say it for the value inside the `Result`.
- A struct literal for a variant with named fields, `AppError::Invalid { field: v }`, states `v` under `field` rather than `Invalid::field`, since the literal's path could be a struct. A pattern of another variant with a field of the same name can read it.
- Only `format!`, `format_args!` and `concat!` get a template. `println!`, `write!`, `panic!` and the log macros are calls with the format string as an argument.
- The field syntax of `tracing` and `log` macros, `?x`, `%x` and `target: ".."`, doesn't parse as Rust. Those calls stay opaque, and so do `insta`'s inline snapshots, `@".."`.
- An attribute whose arguments don't parse as Rust, such as `#[instrument(fields(id = ?id))]`, stays one opaque decorator.
- A `flatten` into a type in another file adds a spread until types can be found across files.
- `with` on one field makes the whole type unknown, though serde reads the other fields as usual.
- An internally or adjacently tagged enum, and an untagged one, are unknown.
