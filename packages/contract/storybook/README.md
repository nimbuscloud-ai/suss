# @suss/contract-storybook

Contract reader for [Storybook](https://storybook.js.org/) CSF3 stories (`.stories.ts` and `.stories.tsx`).

```sh
suss contract --from storybook src/components -o summaries/stories.json
suss extract -f react -o summaries/react.json
suss check summaries/react.json summaries/stories.json
```

```tsx
// Button.stories.tsx
import { Button } from "./Button";

export default { component: Button };

export const Primary = {
  args: { label: "Save", disabled: false },
};
```

## What suss reads

| You write | suss records |
|---|---|
| `export default { component: Button }` | target component followed across imports and barrels |
| `export const Primary = { ... }` | one story summary per named export |
| `args` on meta and story | prop inputs with story values overriding meta defaults |
| `render` returning `<Button ... />` | JSX props passed directly to the component |

Generated summaries pair against React component extractions (`-f react`) in `suss check` so missing required props or uncovered branches surface as findings.

## Options

On the CLI, `suss contract --from storybook <file-or-dir>` accepts `-o <file>` and `--allow-empty`. From Node, `generateSummariesFromStories(filePaths, { projectRoot?, componentModules? })` accepts `projectRoot` for relative paths and `componentModules: false` to skip loading nearest-tsconfig TypeScript programs.

## What it can't read

- CSF1 and MDX stories aren't supported, and `play` functions and `argTypes` aren't read.
- Global decorators in `.storybook/preview` aren't seen, and `decorators` or `parameters` behavior isn't evaluated (`render` is inspected only for JSX props passed directly to `component`).
- Arg values stay as evaluated strings or source text rather than structured `TypeShape` types, and a `component` built dynamically by a function or typed only in `.d.ts` files doesn't record a module path.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-storybook.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
