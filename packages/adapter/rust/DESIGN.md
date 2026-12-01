# Rust adapter design

The rules this package follows when it lays out a Rust project: which
packages and files it reads, which of them are test code, and where a
`use` path leads. The [README](./README.md) says what the package is for.

## Which packages are read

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
  package of its own, the same as a package with no workspace above it.

Every package is read, whatever workspace it is in, with one exception:
a crate that a `[patch]` entry points at and that no workspace lists and
no package depends on by path. The repository keeps it as a replacement
for a published crate, so it is another project's code, the way the Go
adapter treats a `vendor` folder. It is listed in `carried` and its
files are left out. A patched crate that a package also depends on by
path is read.

A package's `version` and `edition` can say `{ workspace = true }`, and
take the value from `[workspace.package]`. The edition is 2015 when the
package writes none, which is Cargo's default.

suss reads nothing outside the project root. Pointed at one crate of a
larger workspace, it cannot see the workspace's manifest, so an edition
the crate takes from it is unknown (`null`, and its targets and `use`
paths are read with the rules of 2018 and later), and a dependency it
takes from it keeps only its name.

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
has Cargo's rules: a caret when no operator is written, `=`, `~`, `>`,
`>=`, `<`, `<=`, wildcards, commas and pre-releases. When the
requirement admits both versions, or neither, or there is none to go by,
`locked` is null.

`unread` lists each manifest or lock file that is not valid TOML, each
`members` entry that matches no package, each path dependency that
points where the project has no package, and each package that takes a
value from a workspace that is out of reach or does not have it.

## Which crates a package builds

Each crate is a target, with its kind, its name, its crate name in code
(with `-` written `_`) and its root file.

- The library is `[lib]` with its `path` and `name`, or `src/lib.rs`
  when there is no `[lib]`. A library with `proc-macro = true`, or
  `proc-macro` in `crate-type`, is marked.
- Binaries are each `[[bin]]`, plus `src/main.rs` named after the
  package, each `src/bin/x.rs` and each `src/bin/x/main.rs`. A `[[bin]]`
  with no `path` is at `src/main.rs` when it has the package's name, and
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

The 2015 edition also has more places for a listed target with no
`path`. A library can be at `src/<name>.rs`. A binary with no file at
the usual places can be at `src/<name>.rs` when the package has no
library, at `src/main.rs`, or at `src/bin/main.rs`.

The build script is `build` when it is a path, none when it is `false`,
and `build.rs` beside the manifest when there is one. Build scripts are
listed in `buildScripts` so pack health can report them. They are not
read and are not in `files`, and neither is code they generate into
`OUT_DIR`.

## Which files a crate reads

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

### What a cfg leaves in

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
nothing else was read for the same build.

### A name declared more than once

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

Predicates are compared only through `test`. Two declarations under
`unix` and `not(unix)` are known to be two modules, and suss does not
work out that a `use` under `#[cfg(unix)]` can only meet the first.

### What is not followed

Two kinds of file are not followed. A `mod` written inside a macro call
is part of the macro's tokens. A file brought in with `include!` is not
a module, and the design leaves `include!` for pack health to list.
Each lands in `unreached`, which lists every project file that no
crate's module tree reaches. So does the file of a module that is in no
build.

## Which files are test code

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

## How a use path resolves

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
module `from`:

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
another declaration. In a test, bench or example crate neither is left
out, because the harness decides whether `test` is set. When every
declaration of a first segment is left out, a dependency of that name is
the answer.

A crate's name in code is its library's name, which can differ from the
package's. For a path dependency the library's name is known, so
`ledger = { path = "ledger" }` with `[lib] name = "ledger_core"` is
matched as `ledger_core`. A published crate's manifest is not in the
repository, so one whose library is named differently, such as
`md-5`'s `md5`, comes out `unlisted`.

`unlisted` also covers names the `use` takes from the module's own
scope, which the adapter does not read yet: an enum whose variants a
`use` brings in (`use Action::*`), and a name an earlier `use` brought
in (`use unix as platform;` then `use platform::Socket;`).

In a 2015 edition crate, a `use` path starts at the crate root, with a
leading `::` or without one. It leads to what the root declares, or else
to a dependency or the standard library. Any other name is taken as an
item of the root, so the answer is the root's module with the whole path
as `rest`. That is wrong for a published crate whose library has another
name, when no `extern crate` declares it.

### Extern crates

`extern crate time as clock;` declares `clock` in the module it is
written in, the way a `mod` declares a child. `extern crate self as
shop;` declares `shop` as the crate itself. `as _` declares no name.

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
