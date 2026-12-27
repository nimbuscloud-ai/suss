# Rust adapter design

The rules this package follows when it lays out a Rust project: which
packages and files it reads, which of them are test code, and where a
`use` path leads. The [README](./README.md) says what the package is for.

## Packages

`discoverRustProject` walks the project root and reads every
`Cargo.toml` it finds. It leaves out:

- folders whose names start with `.`, and `node_modules`,
- Cargo's output folder: a folder named `target` beside a `Cargo.toml`,
  or any folder named `target` that has the `CACHEDIR.TAG` file Cargo
  writes. Any other `target` folder is kept, because a module can be
  called `target` (`src/target/mod.rs`),
- a folder with a `.cargo-checksum.json`, which `cargo vendor` writes
  into each crate it copies. These are listed in `carried`.

Symbolic links are not followed.

A `Cargo.toml` with `[package]` is a package, and one with `[workspace]`
is a workspace root. A manifest can be both. A package belongs to a
workspace the way Cargo decides:

- The workspace root is the folder `package.workspace` gives, or else
  the nearest folder at or above the package with a `[workspace]` that
  does not exclude it.
- That workspace's members are its own package, the packages its
  `members` entries match, and every package inside the workspace
  folder that a member reaches through path dependencies of any kind.
  `members` entries are globs: `*` and `?` match within a folder name,
  `**` across folders, and `[..]` is a character class.
- A package under an `exclude` path is not a member, unless a `members`
  entry written without a wildcard is that path or a folder above it.
- A package the workspace does not list has no workspace. Cargo would
  refuse to build it from inside that workspace, and suss reads it as a
  package of its own, the same as a package without a workspace above it.

Every package is read, whatever workspace it is in, with one exception:
a crate that a `[patch]` entry points at, when it isn't a workspace
member or a path dependency of any package. The repository keeps such a
crate as a replacement for a published one, so it is another project's
code, the way the Go adapter treats a `vendor` folder. It is listed in
`carried` and its files are left out.

A package's `version` and `edition` can say `{ workspace = true }`, and
take the value from `[workspace.package]`. A package that doesn't write
an edition is in 2015, which is Cargo's default.

suss doesn't read anything outside the project root. Pointed at one crate
of a larger workspace, it cannot see the workspace's manifest, so an edition
the crate takes from it is unknown (`null`, and its targets and `use`
paths are read with the rules of 2018 and later), and a dependency it
takes from it keeps only its name.

### A second run

When nothing has changed, a run returns the last run's summaries from the
extraction cache. After any edit it reads the whole project again.

What counts as a change is an edit to a file in `files` or in
`manifests`, or a file that joins or leaves either list. An edit to a
build script doesn't count, since suss doesn't read its text.

A run isn't kept when it couldn't read some file, or when it read a file
that isn't in `files`. A `#[path]` in a library can lead into the `tests`
folder, for example, and the CLI leaves that folder out of `files`. The
cache wouldn't see an edit there, so such a project is read every time.

### Dependencies

Each entry of `[dependencies]`, `[dev-dependencies]` and
`[build-dependencies]` is read, with the `[target.<platform>]` tables
and the underscore spellings Cargo still accepts. A dependency's name in
code is its table key with `-` written `_`, and `package = ".."` gives
the package behind it when the key renames it. An entry written
`{ workspace = true }` takes its package, version requirement, path and
git source from `[workspace.dependencies]`, where a path starts at the
workspace root.

The locked version comes from the `Cargo.lock` at the workspace root, or
at the package's folder when it has no workspace. The package's own
entry in the lock lists each dependency, with a version when the lock
has more than one version of it. Where it lists the name alone, the lock
has one version and that is the one taken.

A package can depend on two versions of one crate under two keys, and
then its entry lists both:

```toml
http_02 = { package = "http", version = "0.2" } # 0.2.12
http = "1"                                      # 1.1.0
```

Each key's version is the one its requirement admits. `versionReq.ts`
has Cargo's rules: a caret when the operator is left out, `=`, `~`, `>`,
`>=`, `<`, `<=`, wildcards, commas and pre-releases. `locked` is null
when the requirement isn't written, or when it doesn't admit exactly one
of the versions.

`unread` lists each manifest or lock file that is not valid TOML, each
`members` entry that doesn't match a package, each path dependency on a
folder that isn't a package of the project, and each package that takes
a value from a workspace that is out of reach or doesn't have it.

## Crates

Each crate is a target, with its kind, its name, its crate name in code
(with `-` written `_`) and its root file.

- The library is `[lib]` with its `path` and `name`, or `src/lib.rs`
  when there is no `[lib]`. A library with `proc-macro = true`, or
  `proc-macro` in `crate-type`, is marked.
- Binaries are each `[[bin]]`, plus `src/main.rs` named after the
  package, each `src/bin/x.rs` and each `src/bin/x/main.rs`. A `[[bin]]`
  without a `path` is at `src/main.rs` when it has the package's name, and
  otherwise at `src/bin/<name>.rs` or `src/bin/<name>/main.rs`.
- Tests, benches and examples are each `[[test]]`, `[[bench]]` and
  `[[example]]`, plus the files Cargo finds in `tests`, `benches` and
  `examples` the same way.

A target Cargo.toml lists replaces the one Cargo would find with the
same name or root file. Cargo skips files and folders whose names start
with `.`.

Whether targets of a kind are found by place depends on three things:

| `auto<kind>` | edition | that kind listed in Cargo.toml | found by place |
|---|---|---|---|
| `true` | any | either | yes |
| `false` | any | either | no |
| unwritten | 2018 and later | either | yes |
| unwritten | 2015 | no | yes |
| unwritten | 2015 | yes, even as `bin = []` | no |

The 2015 edition also has more places for a listed target without a
`path`. A library can be at `src/<name>.rs`. When the file of a binary
isn't at the usual places, it can be at `src/<name>.rs` if the package
has no library, at `src/main.rs`, or at `src/bin/main.rs`.

The build script is the path `build` gives, or `build.rs` beside the
manifest when `build` isn't written. With `build = false` the package
doesn't have one. Build scripts are listed in `buildScripts` so pack
health can report them. suss doesn't read them or the code they generate
into `OUT_DIR`, and neither is in `files`.

## Module files

A crate's files come from its module tree, which `crateModules` and
`readModules` build by parsing each file for its `mod` declarations.

- The crate root is a module whose `mod x;` declarations look for
  `x.rs` or `x/mod.rs` beside it. So is a `mod.rs` file. Any other file
  `a.rs` looks in `a/`: `mod x;` in `src/basket.rs` is
  `src/basket/x.rs` or `src/basket/x/mod.rs`.
- `mod x { .. }` is a module written in place. Its own `mod y;`
  declarations look in a folder named `x`, below the folder the file
  around it looks in.
- A `#[path = ".."]` on `mod x;` is resolved from the folder of the
  file it is written in, or of the inline module it is in, and the file
  it gives looks beside itself for its own modules. On `mod x { .. }`,
  or as `#![path = ".."]` inside it, the path is the folder the module's
  declarations look in.
- `r#type` is the module `type`, in `type.rs`.

A `mod x;` whose file is missing is listed in `unresolved`, with the
declaration's `cfg` attributes. Rust apps with paid features often
declare modules under `#[cfg(feature = "private")]` whose files are not
in the public repository, and the `cfg` says why the file is absent.
Having both `x.rs` and `x/mod.rs` is listed too, since rustc rejects it,
and so is a `#[path]` that leads back to a file the module is inside.

### Conditional compilation

suss does not know which platform or features an app is built for, so a
predicate such as `unix` or `feature = "x"` could be true or false, and
code under it is read. `test` is settled, because Cargo compiles a crate
once without it and once with it. Each `cfg` is worked out for both
builds, through `all`, `any`, `not`, `true` and `false`:

| `cfg` | normal build | test build | the module is |
|---|---|---|---|
| `test`, `all(test, unix)`, `not(not(test))` | no | maybe | `testOnly` |
| `not(test)`, `not(any(test, unix))` | maybe | no | `normalOnly` |
| `unix`, `any(test, unix)` | maybe | maybe | in both |
| `any()`, `false`, `all(test, not(test))` | no | no | left out |

A `cfg` counts whether it is on the declaration, inside the file or body
as `#![cfg(..)]`, or on a module above.

`cfg_attr(a, b)` adds the attribute `b` where `a` is true, and can be
inside another `cfg_attr`. Under one that cannot be settled, a `path` is
there in some builds, so the module can be in several places:

```rust
#[cfg_attr(unix, path = "unix.rs")]
#[cfg_attr(windows, path = "windows.rs")]
mod imp; // unix.rs, windows.rs or imp.rs
```

Every one of these files that exists is read. rustc takes the first
`path` an item has, so a later one counts only in builds where the
earlier ones are absent, and the place the name gives counts only where
all of them are. With `cfg_attr(test, path = "fake.rs")` that leaves
`fake.rs` as the `testOnly` module and `imp.rs` as the `normalOnly` one.
A file a `path` gives that does not exist is listed in `unresolved` with
the `cfg_attr` predicate. The file the name gives is expected only when
suss didn't read any other file for the same build.

### Repeated module names

```rust
#[cfg(unix)]
#[path = "unix.rs"]
mod imp;
#[cfg(windows)]
#[path = "windows.rs"]
mod imp;
```

Each declaration is a module, so `children` and `missingChildren` have a
list under each name. Two inline modules of one name are told apart by
where they start in the file. Two declarations that lead to one file are
one module, as in `#[cfg(test)] pub mod util;` beside
`#[cfg(not(test))] mod util;`.

A `use`, or code, under a `cfg` meets only the declarations whose `cfg`
can be true with its own. suss tries every way the options in both can
be set, up to twelve options, and past that settles `test` alone. Two
spellings of one option count as one, so `unix` and
`target_family = "unix"` are the same option. A target can't be both
`unix` and `windows`, and a key a target has one value of, such as
`target_os` or `target_pointer_width`, can't have two. So a `use` under
`#[cfg(unix)]` meets the module under `unix` and not the one under
`not(unix)` or `windows`, and code under neither meets both.

### Macros and `include!`

Two kinds of file are not followed. A `mod` written inside a macro call
is part of the macro's tokens. A file brought in with `include!` is not
a module, and the design leaves `include!` for pack health to list. Both
are in `unreached`, which lists every project file outside the crates'
module trees. The file of a module that isn't in either build is there
too.

## Test code

A file is test code for one of three reasons.

- `testTarget`: the file is in a package's `tests`, `benches` or
  `examples` folder, measured from every package folder above it so
  that a fixture crate inside another package's `tests` folder counts,
  or it is the root of a test, bench or example target. A file whose
  every module belongs to a test, bench or example crate is
  `testTarget` too.
- `testName`: the names suss counts as test code in every language,
  through `isTestFile` in `@suss/behavioral-ir`, measured from the
  project root and from each package folder above the file. For Rust
  that is a folder such as `testing` anywhere.
- `cfgTest`: every module in the file is a test module.

The first two need only the path, and discovery sets them. The others
need the module trees, so `testCodeIn` adds them.

## Use paths

`usePathsIn` opens each `use` tree out into one path per name:
`use axum::{routing::{get, post}, Router};` gives `axum::routing::get`,
`axum::routing::post` and `axum::Router`. `{self}` in a list imports the
module the list is in, `as` gives an alias, `*` is a glob, and a leading
`::` marks the path absolute. Each path records the visibility written
on its `use`, which makes it a re-export, the inline modules around it,
and whether it compiles only for tests: under a `cfg` that is false in a
normal build, on the `use` or an item around it, or inside a function
with `#[test]` or an attribute ending in `::test`, such as
`#[tokio::test]`.

`resolveUsePath(use, from, project)` resolves the first segment, in the
module `from`, and follows the path down through modules as far as it
goes:

- `crate`, `self` and any number of `super`: a module of the crate,
  followed down through child modules as far as the path goes.
- A child module of `from`: the same, with `via: "child"`.
- A child whose file is missing: `missingModule`, with its declaration.
- A name an `extern crate` declares: the crate it gives, found in the
  same way as the crates below.
- A dependency in reach: `local` when it is a path dependency on a
  package of the project, and `external` otherwise, with the requirement
  and locked version. Normal dependencies are in reach everywhere. Dev
  dependencies are in reach in test, bench and example crates and in
  code compiled only for tests. Build dependencies are for the build
  script alone.
- `std`, `core`, `alloc`, `proc_macro` and `test`: `standard`.
- The package's own library, from its binaries, tests, benches and
  examples: `local`, with `via: "ownLibrary"`.
- Anything else: `unlisted`.

A path can lead to more than one of these, and the answer is then
`several`, with a target for each. That happens when:

- A name on the way is declared more than once. The path goes on through
  each declaration, so `crate::imp::fd::Raw` can reach `fd` in one `imp`
  and stop at another that has no `fd`. A declaration whose file is
  missing is one of the targets, as `missingModule`.
- Cargo.toml lists a dependency more than once under one name, and the
  entries are different crates: another package per platform, another
  version per platform, or another package for tests.

Code compiled only for tests never meets a `normalOnly` module, and other
code never meets a `testOnly` one, so those are left out when there is
another declaration. In a test, bench or example crate both are kept,
because the harness decides whether `test` is set. When every
declaration of a first segment is left out, a dependency of that name is
the answer.

A crate's name in code is its library's name, which can differ from the
package's. For a path dependency the library's name is known, so
`ledger = { path = "ledger" }` with `[lib] name = "ledger_core"` is
matched as `ledger_core`. A published crate's manifest is not in the
repository, so one whose library is named differently, such as
`md-5`'s `md5`, comes out `unlisted`.

A first segment that is no module, crate or dependency is looked up in
the module's own names: an item it declares, such as an enum
`use Action::*` reads, then a name its own `use` declarations bring in,
then a name a glob brings in. `use unix as platform;` and then
`use platform::Socket;` leads to `unix::Socket`, and a glob is followed
into the module it reads. Each glob is gone into once for each path, so
globs that read each other end. The path leads to a module target with
`via: "scope"`. A name none of these declare is `unlisted`.

Rust rejects a `use` path whose first name could mean two different
modules, so when a dependency has the name, the path goes to the
dependency before an import or a function of that name. After
`pub use uuid::{uuid, Uuid};`, which imports the macro `uuid`, the path
`uuid::Uuid` still leads to the crate. A type or trait the module
declares under that name comes first.

In a 2015 edition crate, a `use` path starts at the crate root, with a
leading `::` or without one. It leads to what the root declares, or else
to a dependency or the standard library. Any other name is taken as an
item of the root, so the answer is the root's module with the whole path
as `rest`. That is wrong for a published crate whose library has another
name, unless an `extern crate` declares it.

### Extern crates

`extern crate time as clock;` declares `clock` in the module it is
written in, the way a `mod` declares a child. `extern crate self as
shop;` declares `shop` as the crate itself. One written `as _` doesn't
declare a name.

| the item is in | `clock::x` finds it from | `::clock::x` finds it from |
|---|---|---|
| the crate root, 2018 and later | every module, unless one has its own `clock` | every module |
| the crate root, 2015 | every module | every module |
| another module `m`, 2018 and later | `m` alone | nowhere |
| another module `m`, 2015 | nowhere | nowhere |

In all four, a path that reaches the module first finds it too:
`crate::clock::x`, `self::clock::x` or `super::clock::x`. suss does not
check whether the item is `pub`.

The crate root's items come before a dependency with the same name, so
after `extern crate time as chrono;` the path `chrono::x` leads to
`time`. A name that two items declare under different `cfg`s leads to
both crates, with the same rule for test code as modules have.

Two forms are left out. An `extern crate` inside a function body counts
only in that body, and is not read. And when every item or module of a
name is under a `cfg` such as `unix`, rustc goes on to a dependency of
that name on the other platforms. suss stops at what is declared.

## Names

`readRustFiles(project)` reads every crate's module tree and parses each
file once. `emitRustFacts(db, project, read)` then states the facts the
shared resolution rules read, so the rules work out which function a
call runs, or which crate a name comes from, the same way they do for
the other languages. A file that fails to read or parse is in
`read.unread` with the reason, and the rest are still read.

| what | key |
|---|---|
| a node | its file and span, `file:start-end` |
| a module | its file, or `file#start` for `mod x { .. }` |
| the module as test code sees it | the module's key with `@tests` added |

A declaration only tests compile is exported to the module's test view
alone, and the test view re-exports everything the module exports. Test
code reads a module through its test view and other code through the
module's own key, so normal code never resolves to a test declaration.
A declaration is test code when it is under `#[cfg(test)]`, is a
`#[test]` function, or is in a test file.

A `use x::*` re-exports the names of `x` less two kinds, each stated as
`exportsOver`:

- A name the module declares or lists in a `use`, since that one wins:

  ```rust
  pub use crate::shared::*;      // shared has a `run` too
  pub fn run() {}                // this module's `run`
  ```

  A type and a function can share a name, so the module's own type
  leaves the glob's function in place. An item behind a `cfg` the glob
  isn't behind leaves the glob's name in place too, since a build
  without it uses that one.
- A private name of `x`, unless the module is inside `x`.

A glob of an enum exports each of its variants. When two globs bring in
the same name both are found, because Rust refuses a use of it.

### What a name refers to

A name on its own is looked up from where it is read, outward:

1. The latest `let` of the name in each block around it. A `let` is in
   scope from the end of its statement, so `let total = total + 1;`
   reads the `total` before it, and each `let` starts a new name.
2. The parameters of the closure or function around it, and the names a
   `match` arm, an `if let`, a `while let` or a `for` binds.
3. The items and `use` declarations of the blocks around it.
4. The type parameters of the items around it.
5. The module: its items, then its `use` names, then the names its globs
   bring in, then Rust's prelude (`Option`, `Some`, `Vec`, `String`,
   `Ok` and the rest, the 2024 edition's `Future` too), then the name in
   the one outside crate a glob reads, when there is exactly one. A
   primitive type such as `usize` in `usize::try_from` is in
   `std::primitive`.

A function or an impl nested in a block sees the block's items and none
of its locals. An identifier in a pattern binds a name unless it reads a
constant, a static, a unit struct or a variant. An imported name with a
capital letter is taken to be one of those. A path in a pattern, such
as `Event::Idle`, always reads.

The module lookup runs once for each crate and `cfg` the file is in,
and every declaration it finds is kept. So a read under no `cfg` of a function
declared once under `cfg(unix)` and once under `cfg(windows)` gets both.

### Paths

In `db::users::find`, `relay::routing::get` or `Basket::new`, each
segment after the first reads its name off the one before it, and a
segment that is a module or an outside path imports it whole. So
`relay::routing::get(list)` comes from `relay::routing`'s `get`, the
same as after `use relay::routing::get;`. A segment a module re-exports
with `pub use` is followed through the re-export. `Self` is the type the
impl around it is for, or the trait around it. A qualified path such as
`<T as Trait>::f` is left unresolved.

### `use` and re-exports

| written | facts |
|---|---|
| `use relay::routing::get;` | the name imports `get` from `relay::routing` |
| `use crate::store::Basket;` | the name imports `Basket` from the module `store` |
| `use crate::store;` | the name imports the whole module |
| `use Action::Run;` | the name is the variant |
| `pub use x::y;` | the module re-exports `y` |
| `pub use x::*;` | the module re-exports all of `x` |
| `use x::y;` without `pub` | the module exports the name, for its child modules |
| any item | the module exports it, private ones too, for its child modules |

### Items and impl blocks

| written | facts |
|---|---|
| `struct S { a: A }` | S is an object with the property `a`, and `a` is an `A` |
| `struct P(u8, A)` | P has the properties `0` and `1` |
| `enum E { V(A), W { b: B } }` | E has each variant, each variant extends E and has its fields by position or name |
| `trait T: U { fn m(&self) {..} }` | T is an `interfaceType`, has `m` and extends `U` |
| `impl S { fn m(&self) }`, in any file of the crate | S has `m` |
| `impl T for S` | S extends T, and `extendsNamed` records `T` as written |
| `impl<X> S<X>` | the same, for S |
| `fn f(x: A) -> B` | f is a function, x its parameter 0 and an `A`, and f returns a `B` |
| `self` | f's receiver, an instance of the impl's type or of the trait |
| `type Output;` in a trait | the trait has `Output`, a type of its own |
| `type Output = S;` in an impl | the impl's type has `Output`, which is S |
| `const C: A = v`, `static` | C is v, and an `A` |
| `type R = S` | R is S |
| `type R = u8`, or a tuple | R is a type of its own |

A written type loses `&`, `Box`, `Arc` and `Rc`, and `impl T` and
`dyn T` are the trait. A method in an impl only tests compile is left
off a type that has a method of the same name in other code. Every
function and closure in test code is `functionInTests`, and every
struct, enum and union is `typeInTests`, so the shared rules never
count an impl for a test type as a trait's implementation.

A local's writes are settled once its file is walked. One `let` with a
value is the value. Assignments too go through `valueLeftByWrites` in
@suss/resolution, which the other adapters share.

A member or a field written as a raw identifier, `r#type`, is stated
under `type`.

### Writes to a field or an entry

| written | facts |
|---|---|
| `job.retries = v`, where a `let` in the same function declares `job` | the object `job` refers to has `v` in `retries`, once the writes settle the way a local's do |
| `self.retries = v` in a method | an object of the impl's type has `v` in `retries` |
| `job.retries = v` through a parameter, a local a closure captures, or a chain of fields | `v` went into `retries` of some object the rules can't tell |
| `slots[at] = v` | `slots` has `v` under some key |
| any of these, and `job.retries += 1` | the target is assigned the value on the right, and a compound write stores nothing |

The first three are `storesProperty` with the last column `name`,
`receiver` or `unplaced`. A write through a local that doesn't settle is
`unplaced` too.

### Loops and iterator callbacks

| written | facts |
|---|---|
| `for user in users`, `for user in &users`, `for user in users.iter()` | `user` is each element of `users` (`elementOf`) |
| `users.iter().map(\|user\| ..)`, and the other iterator methods that call a closure with each element | the same, for the closure's first parameter |
| `for (name, kind) in pairs`, `for Badge { label, .. } in badges` | each name is a part of each element, `0` and `1` or `label` (`elementPartOf`) |
| `for (at, user) in users.iter().enumerate()` | `user` is each element of `users`, and `at` is its position (`positionOf`) |
| `for n in load()` | `n` is each element of what `load()` returns |

A closure counts only when the iterator starts at `iter()`, `into_iter()`
or `iter_mut()`, because `Option` and `Result` have their own `map` and
`filter`. Between that call and the closure, the iterator can have steps
that pass elements on unchanged, such as `filter`, `skip` or `rev`, and
one `enumerate()` right after the start. A step that changes the
elements, such as `map`, leaves the next closure with no element. When
a `for` loop's value isn't such a chain, the loop's name is each element
of the whole value.

### Left for later

- A macro's tokens are skipped. `emitNameFactsIn(ctx, root)` walks a
  tree parsed from them, and a read there looks names up from the code
  around the macro.
- A call's result gets no type.
- `T::f()` on a type parameter is left open. So is a method on a trait
  object when two types outside the tests have an impl for the trait.
- A glob `use` inside a function body, such as `use Mode::*;`, brings in
  nothing.
- A member read off an alias of an outside type, such as `Json::String`
  after `type Json = serde_json::Value;`, gets no origin.

## What a pack reads

A pack declared with `@suss/recognize` asks the ops in
`@suss/recognize/ops` about calls and values, and the ops ask the fact
source. `bindRustProject(db, { files, facts, words, rows })` readies the
evaluator and the fact source for a run, and `factSourceOf(db)` gives
the one fact source the run shares. `rustPackRows(packs)` gives the
`rows`, what the value engine reads the packs' responses as.

```rust
use axum::{routing::{self, get}, Router};

let app = Router::new()
    .route("/ping", get(ping).post(pong))
    .route("/late", routing::get(late));
```

A declaration writes a library's names as Rust paths. `from: ["axum",
"axum::routing"]` with a root called `Router` and a role called `get`
reads both lines, whichever way the file imports them. `Router::new` is
the constructor of `Router`, so a table lists the type.

### The members Rust states in its own words

| Member | What Rust gives |
|---|---|
| `writtenAs`, `writtenAsEach` | What the rules follow a value to, and then the call behind a `?`, an `unwrap()` or a wrapper around one. What `Client::builder().timeout(t).build()` makes is the call the builder starts with. |
| `nameOf` | What the evaluator settles the value to, or the path as written, `{self.table}`, when the ops ask for a reference. |
| `argOf` | `None` and `()` as nothing, a settled string, number or bool, a call with its arguments, or the expression as written. |
| `formOf`, `shapeOf` | `function` for a closure. A struct literal, `Ok(x)`, `Some(x)` and a JSON object are objects. An array, a tuple and `vec![..]` are lists. |
| `memberName` | Null for a member a variant wraps, `Ok::0`. |
| `constructedClass` | The type before `new`, `default`, `builder`, `with_..` or another constructor's name, called what its crate exports it as. |
| `otherDeclarationsOf` | A type's impl blocks. |
| `typedAs`, `valueTypedAs`, `declares` | The type a value is declared as, through a reference, `Arc`, `Rc` and `Box`. A parameter's own type is the answer whatever its callers pass. |
| `spellsGlobal`, `callsGlobal` | The full path, `std::env::var`, and a macro with its bang, `println!`. |
| `encodedOf`, `decodedOf` | serde_json's `to_*` and `from_*` functions, followed through `?` and a name. |
| `typeShapeOf` | The JSON serde writes: a struct by its attributes, a JSON body by its entries. |
| `constructionSitesOf`, `writtenUnder` | The struct literals that build a method's `self`. |

Code outside the tests never reads a value a test writes, whether the
test is in a file of its own or in a `#[cfg(test)]` module.

### Wrappers

```rust
let shared = Arc::new(Mutex::new(Client::builder().build()?));
let client = shared.lock().unwrap().clone();
```

Both names read as the client. The standard library's part of that is
built in: `new` on `Arc`, `Rc`, `Box`, `Mutex`, `RwLock`, `RefCell` and
`Cell`, and methods such as `clone`, `lock` and `map_err`. A pack
declares its own library's, as tokio's `Mutex` in `transparentWrappers`
and anyhow's `context` in `returnsReceiver`. `rustPackWords(packs)`
collects them for `bindRustProject`.

A project can write its own `lock` or `ok`. When it does,
`bindRustProject` asks what each call of that name runs, and a call that
runs the project's method is read as what the method returns.

### The pack runner

`pack.ts` gives `@suss/recognize`'s runner what it needs to know about
Rust.

| Function | What it runs |
|---|---|
| `rustRouteSets(files, packs, db)` | Each declared route table, over every file at once. |
| `rustDeclaredUnits(file, packs, db)` | The declared discovery patterns in one file. |
| `rustRequestsAt(site, file, packs, db)` | The request hooks, at a call or a macro call. |
| `rustDeclaredEffectsAt(site, file, packs, db)` | The invocation hooks at a call or a macro call, and the access hooks at every site. |
| `rustReadSites(root)` | The index, field, call and macro sites of one body, a macro's arguments included. A closure's and an `async` block's sites are its own. |

The calls of a `#[cfg(test)]` module are left out of a route table. The
caller leaves out the files that are test code.

### A macro that returns an error

```rust
ensure!(order.paid, "order {id} is unpaid");
bail!("no such order");
```

anyhow's `bail!` returns an error from the function it is called in, and
`ensure!` does unless its first argument is true. A pack declares them
in `errorReturns`, and `rustErrorReturnAt(macro, file, packs, db)` says
when a call of one returns:

| `returns` | What the macro does |
|---|---|
| `always` | It returns every time. |
| `unless` | It returns unless `condition` is true. |
| `unreadCondition` | It has a condition, and its tokens weren't read far enough to give it. |

The macro is found through a `use`, an alias, a glob, `#[macro_use]` or
the project's own re-export. A `macro_rules!` of the project with the
same name wins over a glob and `#[macro_use]`, whichever crate of the
workspace defines it. The path conditions in `rustBodyPaths` don't ask
`rustErrorReturnAt` yet, so they read both macros as ordinary calls.

### A unit for each route

`rustRouteUnits(files, packs, run)` makes a unit for each route the
tables find. `extractRustProject` turns those into summaries.

| The route | Its unit |
|---|---|
| The handler is a function, a method or a closure | On that function, where it is written. A closure has the route as its label. |
| The handler is anything else, `get(make(1))` or a tower service | Announced where the route is registered, with nothing read from its body. |
| A path isn't one string, or no code that suss read serves the router | On the handler, without a path, and it says why. |
| A link of the router isn't in the table, `.plugged(x)` | Announced at the link, without a method or a path, since the link may serve routes of its own. |

An unread link, and a `nest` of something that isn't a router, are also
listed on every route of the pack as what may serve other paths. A
link in the pack's `fallbacks` is only listed there.

The first piece of a path can be a base path the deployment sets,
`format!("{base}/orders")`, and stays in it as a hole.

### What a handler takes from the request

A pack's `extractors` are the types a library fills from the request
when a handler has one as a parameter. `Path((shop, id))` is two
parameters, and each takes a hole of the route's path by its position.

Some of them can fail before the handler runs, and the unit then has a
branch with the status the library sends: a `Path<u32>` for a path with
text in it, or a `Json<NewOrder>` for a body that isn't one. An
extractor in an `Option` or a `Result` hands the failure to the handler.
A type of the project that implements `FromRequestParts` has the role of
no extractor, and what it sends when it fails is left out.

### The layers around a route

```rust
Router::new().route("/orders", get(list)).layer(from_fn(signed_in))
```

`layer` runs around the routes the router has by then, so the pack
declares it as a wrapper that covers the links before it. suss doesn't
read what `signed_in` sends. The unit has the layer as a wrapper that
went unread, with a gap, and a finding about a status that a layer may
send has low confidence. A layer that the pack lists has the statuses
the pack gives it, or isn't mentioned when it never responds itself.

### What a handler sends

```rust
async fn show(Path(id): Path<u32>, State(db): State<Db>) -> Result<Json<Order>, AppError> {
    let order = db.find(id).await?.ok_or(AppError::Missing)?;
    Ok(Json(order))
}
```

A web pack's `responses` says what its library makes a response from:
the trait that turns a value into one, the types and functions with a
status of their own, the builder, and the types that only add headers.
The value engine then reads a response as a value with a status in it.
It follows a status through helpers, names and the arms of a `match`
the way it follows any other value.

`rustResponseBranches(fn, file, run, sent)` gives a branch for each
response on each path of `rustBodyPaths`.

| The path ends with | What it sends |
|---|---|
| A returned value | The value's status. A tuple sends the status it starts with, or for headers, what the last part has. |
| Nothing, or `Ok(())` | The library's status for a value that states none, 200 in axum. |
| `Err(e)` | What `e` sends. axum sends a string in an `Err` with 200. |
| `?` | What the error sends, after `map_err`, `ok_or` or `ok_or_else`, or after the `From` impl for the error's type. |
| A `Result` from a call | One branch for `Ok` and one for `Err`. |
| `panic!` | A `throw`, with no status. |

A value of the project's own type goes through the `into_response` its
impl writes, with `self` as the value, so `Err(AppError::Missing)` sends
the status of that arm. A `#[from]` on a variant's field counts as a
`From` impl.

When suss can't read the value, the declared type can still give the
status: a `Json<Order>` is a 200 whatever it was built from. The type's
own `into_response` gives one only when it sends the same status for all
of its values. Otherwise the branch has a status that isn't known, with
the expression it comes from. When a status is one of several, there is
a branch for each, and all of them say that suss can't tell which one a
request gets.

The body of a branch is the JSON of what `Json(..)` is given, or of the
`T` in a declared `Json<T>`. It is text for a string.

### A unit for each request

```rust
async fn fetch(&self, id: u32) -> Result<Option<Order>, reqwest::Error> {
    let resp = self.http.get(format!("{}/orders/{id}", self.base)).send().await?;
    if resp.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    Ok(Some(resp.error_for_status()?.json().await?))
}
```

`rustClientUnits(file, packs, run)` hands each call in a function's own
body to the packs' request hooks, and makes the function a client of
every request they find. A function that sends two requests is two
units. Code that only a test build has gives none.

A closure and an `async` block are functions of their own, since the
code in one runs apart from the code around it. Neither has a name, so
its unit is numbered the way Rust's symbols are: the first in `sync` is
`sync::{closure#0}`.

The branches are the paths of `rustBodyPaths`, where a `?` that fails,
an `Err` and a `None` end in a `throw`. A test is a condition the
checker can compare when it asks about the status, however it is
written:

| Code | The condition |
|---|---|
| `resp.status() == StatusCode::NOT_FOUND` | the status is 404 |
| `resp.status().is_success()` | the status is 200 to 299 |
| `match resp.status()`, with `StatusCode::OK \| StatusCode::CREATED`, `200..=299` or `s if s.is_server_error()` | the statuses of the arm, and none of an arm before it |
| `resp.error_for_status()?`, a `match` on it or an `is_ok()` | the statuses the pack says the check lets through |
| A name one of these was kept in | the same |

`responseReads.ts` finds the body a path reads, and the type it is read
into: the call's own `json::<Order>()`, the type on the `let`, or the
function's return type inside its `Ok` and `Some`. The fields are the
ones serde takes for that type. A body that goes into a struct field or
a function's argument has no type here, so its unit lists no fields.

### What a pack can't read yet

- `forksOf` and `takingArms` are left out, so a request whose URL
  depends on an `if` isn't read once for each arm. A mount of a router
  that depends on one, or on a `cfg`, has the routes of each router it
  can be, and doesn't say that only one of them is there.
- A router a trait's method returns isn't found when two types have an
  impl for the trait, since the call doesn't say which one's method runs.
- A call has no type, so a client a project function returns out of a
  `OnceLock` isn't read as a client.
- An environment read inside a helper has no variable name. The facts say
  who calls the helper, but `readsFilledIn` isn't stated, so nothing works
  the name out for each caller. `defaultedAt` and `fallbackOf` aren't
  stated either.
- The facts state no `bodyCallAt`, so the statements of a closure aren't
  a route table's entries.
- A client kept in a `LazyLock` or a `OnceLock` static is typed as the
  lock, and isn't followed to what its closure returns.
- A parameter declared as a primitive, `count: u64`, has no type key, so
  a JSON body with one in it reads that entry as unknown.
- An error that a `?` converts with an impl of `Into`, or with a `From`
  impl a macro of the project writes, has a status that isn't known.
- The conditions of a response are the source's own text, so two of them
  are never compared as the same test.
- A chain that leaves the router, as in
  `app.oneshot(req).headers().get("etag")`, is still read by its method
  names, so a table whose roles include `get` claims a route there.
