# @suss/adapter-go

The Go language adapter for [suss](https://github.com/nimbuscloud-ai/suss),
which reads a codebase and writes down what each execution path does.
This package parses Go and works out a project's layout: its modules,
its packages, which files are test code, and where each import's code
is. Route and client reading come in later releases, and the CLI does
not call this package yet.

```ts
import { readFile } from "node:fs/promises";

import {
  discoverGoProject,
  importsIn,
  parseGo,
  resolveImport,
  syntaxErrors,
} from "@suss/adapter-go";

const project = discoverGoProject("/path/to/app");
for (const file of project.files) {
  const tree = await parseGo(await readFile(file.path, "utf8"));
  for (const spec of importsIn(tree.rootNode)) {
    const target = resolveImport(spec.path, file.module, project);
    // { kind: "local", dir, via: "module" }, { kind: "external", module, version }, ...
  }
  syntaxErrors(tree.rootNode); // ERROR and missing nodes, in source order
}
```

The adapter reads source and never runs the go command, so it needs no
Go toolchain. It parses with tree-sitter compiled to WASM, built from a
tree-sitter-go change that reads Go 1.26's `new(expr)`;
[grammar/README.md](./grammar/README.md) says where the file came from
and how to build it again.

[DESIGN.md](./DESIGN.md) gives the rules for which files are read, which
are test code, and how an import resolves.

Docs: <https://suss.sh>. Source and issues:
<https://github.com/nimbuscloud-ai/suss>.
