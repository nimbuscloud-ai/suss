# grammar/

`tree-sitter-rust.wasm` is the compiled Rust grammar for
[web-tree-sitter](https://www.npmjs.com/package/web-tree-sitter). It is a
binary checked into the repository, and the build does not produce it.
`src/parser.ts` loads it by path at run time through the extractor's
`treeSitterGrammar`, so the file has to exist on disk next to the
compiled adapter.

The file comes from tree-sitter-rust's GitHub release, not from npm. The
`tree-sitter-rust` npm package stops at 0.24.0, whose grammar reads a
variable named `raw` after `&` as the start of a raw borrow (`&raw`
alone becomes an error) and rejects `unsafe extern "C" { .. }` blocks.
Both are fixed in v0.24.2, which was published only as a GitHub release.

## Where it came from

- Release: [tree-sitter/tree-sitter-rust v0.24.2](https://github.com/tree-sitter/tree-sitter-rust/releases/tag/v0.24.2),
  published 2026-03-27, tag commit
  `77a3747266f4d621d0757825e6b11edcbf991ca5`.
- Asset: `tree-sitter-rust.wasm`, built and uploaded by upstream's
  release workflow. It is used as downloaded, with no change.
- Result: 1,118,099 bytes, SHA-256
  `24c89bd9252255e4aebbcbd7d2d308bd92c86dd95a130fdc80efa49577b8d738`,
  ABI 15. The checksum matches the digest GitHub lists for the asset. It
  loads in web-tree-sitter 0.26.12, the version the workspace installs.

`src/parser.test.ts` fails when the file's SHA-256 is not the one written
here, so replacing the file means updating this page in the same change.

## Fetching it again

```sh
gh release download v0.24.2 --repo tree-sitter/tree-sitter-rust --pattern 'tree-sitter-rust.wasm'
shasum -a 256 tree-sitter-rust.wasm
```

Without the GitHub CLI, the same file is at
`https://github.com/tree-sitter/tree-sitter-rust/releases/download/v0.24.2/tree-sitter-rust.wasm`.
Check the checksum against the one above before copying the file here.

## What a reader of the tree needs to know

Across seven public Rust apps (3,440 files outside `target/`), eight
files have a syntax error. Each ERROR node stays inside one item or
statement, and the rest of the file parses. The forms the grammar does
not read yet:

- two or more attributes on one function parameter, as rstest writes
  `#[future(awt)] #[from(db)] db: Db` (one attribute parses),
- a negative const generic argument, `Clamped<i8, -10, 10, 0>`,
- a struct pattern written with a turbofish,
  `ListeningTrigger::<T> { workspace_id, .. }`,
- an attribute on a tuple element after the first, `(a, #[allow(x)] b)`.

## Replacing it

Take a newer release's `tree-sitter-rust.wasm` the same way, update the
version, the commit and the checksum above, check `NOTICE` against that
version's `LICENSE` file, and run the adapter's tests. A grammar change
that renames a node type the adapter reads fails its tests.

tree-sitter-rust is MIT-licensed. [`NOTICE`](./NOTICE) reproduces its
copyright and permission notice in full, and ships in the published
tarball beside the `.wasm` file, since the package's `files` field
includes `grammar`.
