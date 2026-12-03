# @suss/adapter-go

The Go language adapter for [suss](https://github.com/nimbuscloud-ai/suss),
which reads a codebase and writes down what each execution path does.
This package parses Go and works out a project's layout: its modules,
its packages, which files are test code, and where each import's code
is. It also states the facts that say which declaration each name in
the source refers to, and what each expression is: what a call gives
back, what a literal builds, and what an index, a receive or a type
assertion reads. Route and client reading come in later releases, and
the CLI does not call this package yet.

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

To follow names, read every file and state the facts into a database
that `@suss/resolution` asks questions of:

```ts
import { Database } from "@suss/datalog";
import { askResolution } from "@suss/resolution";

import {
  discoverGoProject,
  emitGoFacts,
  readGoFiles,
} from "@suss/adapter-go";

const project = discoverGoProject("/path/to/app");
const read = await readGoFiles(project);
// read.unread lists each file that could not be read or parsed, with the reason
const db = new Database();
emitGoFacts(db, project, read);
askResolution(db, ["/path/to/app/web/web.go:310-325"]);
db.lookup("wantedResolves", 0, "/path/to/app/web/web.go:310-325");
// the `Find` method `s.repo.Find` calls, found through the field's declared type
```

The adapter reads source and never runs the go command, so it needs no
Go toolchain. It parses with tree-sitter compiled to WASM, built from a
tree-sitter-go change that reads Go 1.26's `new(expr)`;
[grammar/README.md](./grammar/README.md) says where the file came from
and how to build it again.

[DESIGN.md](./DESIGN.md) gives the rules for which files are read, which
are test code, how an import resolves, how a name is keyed and looked
up, what each expression is, and how a struct tag is read.

Docs: <https://suss.sh>. Source and issues:
<https://github.com/nimbuscloud-ai/suss>.
