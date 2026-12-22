# @suss/contract-storybook design notes

Internal summary structure and module resolution details for `@suss/contract-storybook`.

## Summary layout

Each named story export becomes one `component`-kind summary:

- `identity.name` is `Component.Story`, `exportPath` is `[storyName]`, and `boundaryBinding` is a `function-call` binding with `transport: "in-process"`, `recognition: "react"`, and `exportName` set to the component identifier.
- Each key in the merged `args` object becomes a parameter input with `role` set to the arg name and `shape` set to `{ type: "ref", name: valueText }`, where string constants evaluate to their string and other expressions keep their source text.
- One default transition has `output: { type: "render", component: componentName }` without evaluating the render body.
- `metadata.component.storybook` stores `story`, `component`, `componentModule` (`workspace`, `file`, `name`), `componentImport`, `args`, `argReaders` (when `decorators` or `render` is present), `renderProps`, and `provenance: "independent"`.
- Confidence is `{ source: "derived", level: "medium" }` because stories cover selected prop combinations rather than every component branch.

## Component and render inspection

- Story files are grouped by nearest `tsconfig.json` so path aliases resolve through `@suss/adapter-typescript` and `@suss/recognize` (`discoverEntryObject`).
- Passing `componentModules: false` skips tsconfig program loading for lightweight discovery checks (used by `sampleContract`).
- `renderProps` lists JSX prop names and `"children"` passed directly to the component element by a `render` function, omitting `renderProps` when the element spreads anything other than the first parameter of `render` or renders through another wrapper.

## Package dependencies

Depends on `@suss/behavioral-ir`, `@suss/adapter-typescript`, `@suss/recognize`, and peer dependency `ts-morph`.
