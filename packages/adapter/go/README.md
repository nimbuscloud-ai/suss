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
Go as in the other languages. Units, responses and client summaries
come in later releases, and the CLI does not call this package yet.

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

To read what an expression comes to, bind the evaluator to the same
database and pass it a node:

```ts
import { bindGoEvaluator, evaluatedValue, soundValueOf } from "@suss/adapter-go";

const facts = emitGoFacts(db, project, read);
bindGoEvaluator(db, { files: read.files, facts });
evaluatedValue(pathArgument, db);
// a string, a template such as "/api/v1/users/{id}", a status number, or a hole
soundValueOf(errArgument, db);
// every value it can have in any run, or a hole when the reader can't see every run
```

To run a pack, bind the project once, then hand the pack runner the
files and the pack:

```ts
import { relative } from "node:path";

import {
  bindGoProject,
  goDeclaredEffectsAt,
  goReadSites,
  goRequestsAt,
  goRouteSets,
} from "@suss/adapter-go";

bindGoProject(db, { files: read.files, facts });
const files = read.files.map((parsed) => ({
  parsed,
  displayPath: relative("/path/to/app", parsed.path),
}));
goRouteSets(files, [pack], db);
// each route table the pack declares, composed over every file
goRequestsAt(call, file.path, [pack], db);
// the method, path and host of each request the pack reads at a call
goReadSites(fn).flatMap((site) => goDeclaredEffectsAt(site, file.path, [pack], db));
// the storage, SQL and message effects the pack records in a function
```

`bindGoProject` also binds the evaluator, so a pack's URL, path or SQL
text reads through the same values as `evaluatedValue`. The fact source
it builds, `factSourceOf(db)`, is what `@suss/recognize/ops` reads, and
[DESIGN.md](./DESIGN.md) lists the members Go states in its own words
and the ones it leaves to the ops.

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
