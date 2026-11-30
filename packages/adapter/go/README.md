# @suss/adapter-go

The Go language adapter for [suss](https://github.com/nimbuscloud-ai/suss),
which reads a codebase and writes down what each execution path does.
So far this package parses Go, and the CLI does not call it yet.

```ts
import { parseGo, syntaxErrors } from "@suss/adapter-go";

const tree = await parseGo(source);
syntaxErrors(tree.rootNode); // ERROR and missing nodes, in source order
```

The adapter reads source and never runs the go command, so it needs no
Go toolchain. It parses with tree-sitter compiled to WASM, built from a
tree-sitter-go change that reads Go 1.26's `new(expr)`;
[grammar/README.md](./grammar/README.md) says where the file came from
and how to build it again.

Docs: <https://suss.sh>. Source and issues:
<https://github.com/nimbuscloud-ai/suss>.
