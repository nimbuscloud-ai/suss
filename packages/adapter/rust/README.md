# @suss/adapter-rust

The Rust language adapter for [suss](https://github.com/nimbuscloud-ai/suss),
which reads a codebase and writes down what each execution path does.
This package parses Rust and works out a project's layout: its Cargo
workspaces and packages, the crates each package builds, each crate's
module tree, which files are test code, and where each `use` path leads.
It states what every name in the source refers to as facts for the
shared resolution rules. Route and client reading come in later
releases, and the CLI does not call this package yet.

```ts
import { readFile } from "node:fs/promises";

import {
  discoverRustProject,
  innerModule,
  parseRust,
  readModules,
  resolveUsePath,
  testCodeIn,
  usePathsIn,
} from "@suss/adapter-rust";

const project = discoverRustProject("/path/to/app");
const modules = await readModules(project);
for (const [file, inFile] of modules.modulesByFile) {
  const tree = await parseRust(await readFile(file, "utf8"));
  const uses = usePathsIn(tree.rootNode);
  // Two crates can read one file, and it is then a module of each.
  for (const module of inFile.filter(({ inline }) => !inline)) {
    for (const use of uses) {
      const from = innerModule(module, use.inlineModules);
      if (from !== null) {
        resolveUsePath(use, from, project);
        // { kind: "module", via: "crate", module, rest: ["Basket"] }
        // { kind: "external", dependency: { package: "axum", requirement: "0.8", locked: "0.8.4" }, rest }
        // { kind: "local", via: "path", package, target, rest }, { kind: "standard", crate: "std", rest }, ...
        // { kind: "several", targets }, when the answer depends on the platform or the features
      }
    }
  }
}
testCodeIn(project, modules); // tests/, benches/, examples/ and #[cfg(test)] modules
modules.unreached; // files outside the crates' module trees
project.buildScripts; // listed, never read
```

The names in the source become facts for the shared resolution rules:

```ts
import { Database } from "@suss/datalog";
import { askResolution } from "@suss/resolution";

import { emitRustFacts, readRustFiles } from "@suss/adapter-rust";

const read = await readRustFiles(project); // read.unread: files that failed, with why
const db = new Database();
emitRustFacts(db, project, read);
askResolution(db, [callKey], "wanted");
db.lookup("wantedResolves", 0, callKey); // the function `cart.total()` runs
```

The adapter reads source and Cargo files and never runs cargo or a build
script, so you don't need a Rust toolchain. It parses with tree-sitter
compiled to WASM, from the tree-sitter-rust v0.24.2 release;
[grammar/README.md](./grammar/README.md) says where the file came from
and how to fetch it again.

[DESIGN.md](./DESIGN.md) gives the rules for which packages and files
are read, which are test code, how a `use` path resolves, and which
declaration a name refers to.

Docs: <https://suss.sh>. Source and issues:
<https://github.com/nimbuscloud-ai/suss>.
