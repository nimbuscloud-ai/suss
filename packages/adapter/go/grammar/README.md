# grammar/

`tree-sitter-go.wasm` is the compiled Go grammar for
[web-tree-sitter](https://www.npmjs.com/package/web-tree-sitter). It is a
binary checked into the repository, and the build does not produce it.
`src/parser.ts` loads it by path at run time through the extractor's
`treeSitterGrammar`, so the file has to exist on disk next to the
compiled adapter.

No released tree-sitter-go reads Go 1.26's `new(expr)`, such as
`new(time.Now())` or `new(int(n))`. The 0.25.0 release reads `new` as
taking a type, so the call becomes an ERROR node and the struct literal
around it loses fields. Upstream issue
[tree-sitter/tree-sitter-go#201](https://github.com/tree-sitter/tree-sitter-go/issues/201)
is open. This file is built from the pull request that fixes it,
[#202](https://github.com/tree-sitter/tree-sitter-go/pull/202), which
lets the first argument of `new` be a type or an expression and prefers
the type.

## Where it came from

- Source: tree-sitter-go pull request #202, commit
  `e97394289ad02c28ca4c60ad1ed2673b9cb90661` (branch
  `canopy/go-new-expr` of `canopy-labs/tree-sitter-go`). Upstream keeps
  it as `refs/pull/202/head`. The pull request is one commit on upstream
  `2346a3ab1bb3857b48b29d779a1ef9799a248cd7`, which is v0.25.0 plus two
  commits that change only CI files. Its `src/parser.c` was generated
  with tree-sitter-cli 0.25.8, and the build compiles it as committed.
- Built with: tree-sitter CLI 0.26.12, the release binary
  `tree-sitter-macos-arm64.gz` from
  [tree-sitter/tree-sitter v0.26.12](https://github.com/tree-sitter/tree-sitter/releases/tag/v0.26.12)
  (SHA-256
  `a7ddeff2507391ebdfd0b8fa0dfe91babed291ea00d86426cb0e6cfade891697`,
  as the release lists it). `tree-sitter build --wasm` downloaded
  wasi-sdk 29.0 (`wasi-sdk-29.0-arm64-macos.tar.gz` from
  WebAssembly/wasi-sdk) on first use and compiled with it.
- Result: 225,541 bytes, SHA-256
  `69f07ce95ca80fd46dabce79e4ed8c1b4b348481ce44d0db12116fabe4a8f909`,
  ABI 15. It loads in web-tree-sitter 0.26.12, the version the
  workspace installs.

Two builds from separate copies of the source gave the same bytes. The
build writes the output file's name into the module, so a build with any
other `-o` name gives a different checksum.

## Rebuilding it

```sh
gh api repos/tree-sitter/tree-sitter-go/tarball/e97394289ad02c28ca4c60ad1ed2673b9cb90661 > tree-sitter-go.tar.gz
mkdir src && tar -xzf tree-sitter-go.tar.gz -C src
gh release download v0.26.12 --repo tree-sitter/tree-sitter --pattern 'tree-sitter-macos-arm64.gz'
gunzip tree-sitter-macos-arm64.gz && chmod +x tree-sitter-macos-arm64
./tree-sitter-macos-arm64 build --wasm -o tree-sitter-go.wasm src/*/
shasum -a 256 tree-sitter-go.wasm
```

On another platform, download that platform's binary from the same
release. The checksum above comes from macOS on arm64, and no other
platform has been tried. `./tree-sitter-macos-arm64 test`, run in the
source folder, runs the grammar's own corpus, which passed all 68 cases
for this build.

## What a reader of the tree needs to know

The type reading wins wherever the text could be either. `new(Basket)`
gives a `type_identifier` and `new(cfg.Timeout)` gives a
`qualified_type`, even when `cfg` is a variable. A reader of `new`'s
argument should treat those two as a type or a value, and every other
node as a value.

Go 1.27's generic methods, `func (s State) Get[T any](key string) T`, do
not parse yet. Upstream issue
[#200](https://github.com/tree-sitter/tree-sitter-go/issues/200) is open
and has no pull request. The ERROR node stays inside that declaration.

## Replacing it

Once a tree-sitter-go release includes the fix, take its prebuilt file
the way the Python adapter does: `npm pack tree-sitter-go@<version>`,
copy `tree-sitter-go.wasm` here, update the source and hash above, check
`NOTICE` against that version's `LICENSE`, and run the adapter's tests.
`src/parser.test.ts` fails on a grammar that cannot read `new(expr)`.

tree-sitter-go is MIT-licensed. [`NOTICE`](./NOTICE) reproduces its
copyright and permission notice in full, and ships in the published
tarball beside the `.wasm` file.
