# bootstrap/

Bootstrap sets up the ts-morph `Project` lazily and decides which files get parsed. It also gives later passes an O(1) lookup for finding a source file by path or path suffix.

## Place in the pipeline

Bootstrap runs once at the start of an extraction. Before discovery dispatches, the cache layer checks whether a previous extraction's manifest can serve the run. If it can't, bootstrap creates the `Project`, uses each pack's `requiresImport` gate to work out which files are candidates for it, and pre-parses the candidates. Discovery then runs against those parsed files. Later passes, such as the reachable closure and rethrow enrichment, add more files on demand through `lazyAddSourceFile` and find them again through the source-file lookup.

## Key files

- `lazyProjectInit.ts:createLazyProject` builds the `Project`, plus the `projectFileSet` that the closure pass uses to tell files "in" the project from files in node_modules.
- `lazyProjectInit.ts:lazyAddSourceFile` adds a file on demand. It always calls `addSourceFileAtPath`, even when `getSourceFile` succeeds, because type-checker symbol resolution can surface files that `project.getSourceFiles()` does not list until they are added again.
- `bootstrap/preFilter.ts:computePackApplicability` is the per-file dispatch gate. It asks `facts/moduleLoads.ts` which modules a file loads, so `require("p")` and `import("p")` count the same as an import statement. `requiresImport: []` means "ungated", so every file qualifies. Sub-path imports match by prefix.
- `bootstrap/sourceFileLookup.ts:createSourceFileLookup` provides exact-path and `bySuffix` lookup. The suffix lookup scans the cached file list, so its cost grows with the number of files and not with tree depth.

## Gotchas

- **Order matters.** The cache layer reads the tsconfig file list (via `readTsconfigFileList`, which doesn't parse) BEFORE pack applicability runs, and that list feeds the cache key. Bootstrap builds the `Project` only AFTER the cache check decides an extraction is needed.
- **`requiresImport: []` vs. `undefined`.** Both mean "ungated". The empty array is the explicit form: the pack author considered the gate and chose every file. Recognizer-only packs without discovery patterns rely on this. Without a gate they walk every file, which gives the right result but is slow on large monorepos.
- **`lazyAddSourceFile` is idempotent and adds the file again.** ts-morph's `getSourceFile` returns the parsed file if it is present, but the type checker can refer to symbols in files that the current `Project` view does not include. Calling `addSourceFileAtPath` again is safe, and it makes sure the file is available for symbol resolution during closure walks.
- **A shared config package does not resolve before the install.** A package in a monorepo often extends a shared config by its workspace package name, such as `@acme/tsconfig/base.json`. The install links that package into `node_modules`, so in a fresh clone the name resolves to nothing. TypeScript then reports the file missing and reads the project with its default options, the ES5 library among them, and code written against a later library reads as something else: `Object.assign(PanelRoot, { Heading })` is no longer a component, for one. `tsconfigFile.ts:readTsconfigFile` reads such a tsconfig again with each workspace package found where the install would link it. ts-morph reads the tsconfig on its own, so `projectOptionsFor` hands it the options from that second read. Every tsconfig error left after it reaches the run as a `tsconfig` line in the pack health block and a `tsconfigPartlyRead` finding in `check --json`.
- **A missing `node_modules/@types` can make every program build throw.** Without a `types` option, TypeScript lists each `node_modules/@types` above the project whenever it builds a program, through ts-morph's file system. ts-morph remembers the folder of any file it was asked to read, even one that does not exist, and from then on says the folder exists. One `/// <reference path>` into a missing `node_modules/@types` is enough: listing the folder throws, so does every later build, and the run retries the build for each unit until it times out. `automaticTypes.ts:pinAutomaticTypes` reads the list from disk once, the way TypeScript would, and sets it as `types` before the first build.
- **A `.ts` file that only uses `require` shares its names with every other one.** TypeScript takes a file with no import or export statement for a browser script, and all scripts share one scope. Two such files that both say `const express = require("express")` then declare one variable twice, and nothing follows a name with two declarations. The compiler's `moduleDetection: "force"` option would fix it, but ts-morph parses files without passing that option on. `moduleScope.ts:scopeFilesAsModules` marks these files as modules as they are parsed. It leaves a JavaScript file that uses `require` or `module.exports` alone, because the compiler already gives it a scope and would stop reading its `module.exports` if it were marked.
- **`bySuffix` lookup is O(N) in file count.** That cost is acceptable for the rethrow-enrichment pass, which runs once per summary over a file count the project bounds. For lookups that run more often, use the exact path.

## Sibling modules

- `discovery/` consumes the loaded files and the per-pack applicability map.
- `resolve/reachableClosure.ts` calls `lazyAddSourceFile` to load callees that the discovery pass didn't pre-parse.
- `resolve/rethrowEnrichment.ts` uses `createSourceFileLookup` to locate summaries by their file path.
