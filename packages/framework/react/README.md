# @suss/framework-react

Framework pack for [React](https://react.dev/) function components, event handlers, and `useEffect` callbacks in TypeScript and JavaScript.

```sh
suss extract -f react
```

Pass `-f fetch` (or another HTTP client pack) alongside `-f react` to extract network requests inside your components, hooks, handlers, and effects, or pair component props against `suss contract --from storybook` in `suss check`.

```tsx
import { useCallback, useEffect } from "react";

export function OrderRow({ order, onRemoved }: { order: Order; onRemoved: () => void }) {
  useEffect(() => {
    trackView(order.id);
  }, [order.id]);

  const handleDelete = useCallback(async () => {
    await deleteOrder(order.id);
    onRemoved();
  }, [order.id, onRemoved]);

  if (!order) return null;
  return <button onClick={handleDelete}>{order.title}</button>;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `export function OrderRow(...)` or `export default ...` | a component summary for default exports and capitalized exports that return JSX (skipping `.stories.*`, `.test.*`, and `.spec.*` files) |
| `memo(Card)`, `forwardRef(Picker)`, or a project factory returning a component | unwraps `memo`, `forwardRef`, TypeScript casts, and project wrappers to the underlying function component |
| `createRoot(el).render(<App />)`, `hydrateRoot(...)`, `ReactDOM.render(...)`, `ReactDOM.hydrate(...)` | discovers the root component tag (`<App />` or `<Shell.Root />`) even when it isn't exported |
| `{ order, onRemoved }` or `(props)` at parameter 0 | one input per destructured prop name (keeping the external prop name across renames), or one `props` input when undestructured |
| `return <div>...</div>`, `return null`, `throw err` | render trees (elements, attributes, text, expressions, and `&&` or `?:` JSX conditionals), non-JSX return branches, and thrown errors |
| `onClick={() => ...}` or `onClick={handleDelete}` on JSX props matching `on[A-Z]*` | a separate handler summary (`Component.tag.onClick` or `Component.handleDelete`, unwrapping `useCallback`) for callbacks declared inside the component |
| `useEffect(() => { ... }, [order.id])` | a separate `Component.effect#N` summary recording the dependency items (`[]`, `[order.id]`, or `null` when omitted) across named, default, namespace, aliased, and barrel-re-exported React imports |

Calls made during render (including custom hooks such as `useOrders()`) attach to the component's own summary and answer `suss ask 'what does OrderRow reach'`.

## Options

This pack doesn't take any options.

## What it can't read

- Class components (`extends React.Component`) aren't discovered.
- Default exports wrapped in an external library higher-order component (`export default withRouter(Page)`) and unexported boot roots wrapped in another element (`createRoot(el).render(<StrictMode><App /></StrictMode>)`) aren't discovered as React components.
- Lowercase exports returning JSX (`export function renderBadge()`) and custom hooks (`export function useOrders()`) aren't discovered as standalone components, though calls to them from a discovered component are followed.
- Event props passed down from parent props (`onClick={onRemoved}`) or referencing functions declared outside the component body, and `useEffect(fn)` calls passing a function identifier instead of an inline callback, don't produce sub-unit summaries.
- `suss ask` doesn't connect a component's identity to HTTP client summaries extracted from inline `useEffect` or event-handler callbacks; query the HTTP route directly (`suss ask 'what calls DELETE /api/orders/:id'`).

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-react.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
