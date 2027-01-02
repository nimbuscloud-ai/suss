# @suss/extractor

Part of [suss](https://github.com/nimbuscloud-ai/suss), which reads both sides of every call in a repository and says where the two disagree.

Each language adapter reads source code into a `RawCodeStructure`, and `assembleSummary` turns it into the `BehavioralSummary` that `suss check` and `suss ask` read.

```ts
import { assembleSummary, type RawCodeStructure } from "@suss/extractor";

const raw: RawCodeStructure = {
  identity: {
    name: "getUser",
    kind: "handler",
    file: "src/routes/user.ts",
    range: { start: 1, end: 12 },
    exportName: "getUser",
    exportPath: ["getUser"],
  },
  boundaryBinding: null,
  parameters: [],
  branches: [
    {
      conditions: [],
      terminal: {
        kind: "response",
        statusCode: { type: "literal", value: 200 },
        body: { typeText: "User", shape: null },
        exceptionType: null,
        message: null,
        component: null,
        renderTree: null,
        delegateTarget: null,
        emitEvent: null,
        location: { start: 8, end: 10 },
      },
      effects: [],
      location: { start: 1, end: 12 },
      isDefault: true,
    },
  ],
  dependencyCalls: [],
  declaredContract: null,
};

const summary = assembleSummary(raw);
// summary.transitions[0].output.type === "response"
```

## Exports

| Export | What it does |
|---|---|
| `assembleSummary(raw, options?)` | Turns branches, terminals, effects, and `Reading` values into transitions, inputs, confidence levels, and gaps on a `BehavioralSummary`. |
| `enumerateStructuredPaths`, `enumerateOrDegrade` | Walks lowered control-flow blocks (`if`, `switch`, loops, `try`/`catch`) and lists the paths to each exit up to `MAX_PATHS`. |
| `firesOn`, `statementSites` | Places calls and pack-recognized effects onto the branches where they run, skipping lines jumped over by an earlier throw. |
| `composeWrappers`, `composeUnits`, `splitAtHandOffs` | Folds middleware, error handlers, uncaught callee throws, and response helpers into a route's summary. |
| `isSafeUse`, `comparedWhenMissing` | Says whether a program works when a variable it tests or compares is missing. A failure isn't seen when the result of a comparison goes into a field, an export or a caller first. [The design](./DESIGN.md#a-variable-the-code-only-compares) has the details. |
| `PatternPack`, `RouteTableDeclaration` | The types a pack uses to declare routes, wrappers, terminals, and request inputs. |
| `treeSitterGrammar`, `MirroredTree` | Loads a WASM tree-sitter grammar once per process and copies syntax trees into plain objects. |
| `storedPathsOfRun`, `processCodeHasher` | Hashes files and packs and manages the per-checkout extraction cache on disk. |

## More

- [How the extractor assembles a summary](./DESIGN.md)
- [Architecture](../../docs/theory/architecture.md)
- [Pack catalog](https://suss.sh/packs/catalog)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../.github/badges/coverage-extractor.svg)

Apache 2.0. See [LICENSE](../../LICENSE).
