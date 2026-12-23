# Design of `@suss/framework-react`

The [README](./README.md) lists what this pack reads for React function components.

## Discovery layers and transparent wrappers

`reactFramework()` sets `protocol: "in-process"` with `BoundaryBinding.recognition` set to `"react"`. Discovery runs in three layers:

1. `namedExport(["default"])` with an empty `requiresImport` gate so files using the automatic JSX runtime without an explicit `import React from "react"` still match default-exported components.
2. `COMPONENT_EXPORTS`, a declared `namedExport` pattern matching `^[A-Z]` whose body ends in a JSX element or fragment (`bodyEndsIn: "element"`), excluding `**/*.stories.{ts,tsx}`, `**/*.test.{ts,tsx}`, and `**/*.spec.{ts,tsx}`.
3. Four `registeredFunction` patterns (`in: "file"`) matching `createRoot(el).render(<App />)`, `hydrateRoot(el, <App />)`, `hydrateRoot(el).render(<App />)`, and React 17's `render` / `hydrate` from `react-dom` or `react-dom/client`. Each reads the top-level JSX tag at the root argument (`through: "element"`).

`useCallback`, `memo`, and `forwardRef` from `"react"` are declared as `transparentWrappers` returning their first argument unchanged, allowing JSX element targets and call tracking to resolve through `React.memo(forwardRef(Inner))` and custom hooks returning `useCallback(...)`. `useState` setters (`returnedAt: 1`) are marked under `words.leavesArgumentsAlone` so refs passed into state setters stay tracked as component state.

## Handler and effect sub-units

React schedules event callbacks and `useEffect` bodies outside the synchronous render pass. `@suss/recognize` compiles two `subUnits` chains so calls inside those callbacks don't appear as render-time effects on the component itself:

- `HANDLERS` (`renderedProps({ matching: "^on[A-Z]" })`) claims inline functions (`Component.tag.propName`, adding `#N` on collision) and local functions or `useCallback` bindings declared inside the component (`Component.fnName`), giving parameter 0 the `event` input role. Callbacks passed from props or declared at module scope are skipped.
- `EFFECTS` (`callbacks` on `useEffect` imported from `"react"`, including default, namespace, aliased, and project barrel re-exports) claims inline effect callbacks as `Component.effect#N` and stores `kind: "effect"`, `component`, `index`, and `deps` (array of argument source texts, or `null` when the second argument is omitted) under `metadata.react`.
