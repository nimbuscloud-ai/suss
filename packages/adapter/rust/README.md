# @suss/adapter-rust

The Rust language adapter for [suss](https://github.com/nimbuscloud-ai/suss),
which reads a codebase and writes down what each execution path does.
This package parses Rust. Project layout, route and client reading come
in later changes, and the CLI does not call this package yet.

```ts
import { parseRust } from "@suss/adapter-rust";

const tree = await parseRust("pub fn open() -> u16 { 200 }\n");
tree.rootNode.type; // "source_file"
tree.rootNode.hasError; // false
```

The adapter parses with tree-sitter compiled to WASM, from the
tree-sitter-rust v0.24.2 release, so it needs no Rust toolchain.
[grammar/README.md](./grammar/README.md) says where the file came from
and how to fetch it again.

Docs: <https://suss.sh>. Source and issues:
<https://github.com/nimbuscloud-ai/suss>.
