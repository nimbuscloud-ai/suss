# @suss/adapter-go

The Go language adapter for [suss](https://github.com/nimbuscloud-ai/suss),
which reads a codebase and writes down what each execution path does.
This package parses Go and works out a project's layout: its modules,
its packages, which files are test code, and where each import's code
is. It also states the facts that say which declaration each name in
the source refers to, and what each expression is: what a call gives
back, what a literal builds, and what an index, a receive or a type
assertion reads. A pack declared with `@suss/recognize` runs over those
facts, so its route tables, requests and reads find the same things in
Go as in the other languages.

## Install

```bash
npm install --save-dev @suss/cli
```

The adapter ships inside the CLI, and `suss extract --lang go` runs it.

## Call it from your own code

`extractGoProject` reads a whole project into summaries:

```ts
import {
  discoverGoProject,
  extractGoProject,
  withoutTestFiles,
} from "@suss/adapter-go";
import goNetHttpFramework from "@suss/packs/go-net-http";

const { summaries, unreadFiles } = await extractGoProject({
  project: withoutTestFiles(discoverGoProject("/path/to/app")),
  packs: [goNetHttpFramework()],
});
// a summary for each route, for `main` and every `init`, and for every
// function they reach. `unreadFiles` lists each file that couldn't be
// read or parsed, with the reason.
```

A route a test registers is marked as test code. `withoutTestFiles`
leaves out the files that only `go test` reads, and a run without them
takes less time and memory.

The rest of the package is the parts it uses. To read files and imports
yourself:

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

[Using the parts yourself](./DESIGN.md#using-the-parts-yourself) shows how
to follow a name, read what an expression comes to, run a pack, and turn
its route tables into units.

Code outside the evaluator doesn't read a node's text to find out what
a value is. When a spelling isn't read, add the case to the lowering in
`src/values` or to the facts. [DESIGN.md](./DESIGN.md) says how each Go
form is read and what the two readers leave out.

The adapter reads source and never runs the go command, so it needs no
Go toolchain. It parses with tree-sitter compiled to WASM, built from a
tree-sitter-go change that reads Go 1.26's `new(expr)`;
[grammar/README.md](./grammar/README.md) says where the file came from
and how to build it again.

[DESIGN.md](./DESIGN.md) gives the rules for which files are read, which
are test code, how an import resolves, how a name is keyed and looked
up, what each expression is, how a struct tag is read, and what a pack
reads through the fact source.

Docs: <https://suss.sh>. Source and issues:
<https://github.com/nimbuscloud-ai/suss>.
