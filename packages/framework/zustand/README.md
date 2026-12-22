# @suss/framework-zustand

State pack for [Zustand](https://zustand.docs.pmnd.rs/) client stores in TypeScript and JavaScript.

```sh
suss extract -f react -f zustand
```

Pass `-f zustand` alongside `-f react` or `-f node` to attach store reads and writes to your components, hooks, and exported functions.

```tsx
import { create } from "zustand";

export const useCartStore = create(() => ({
  items: [] as string[],
  coupon: null as string | null,
}));

export function CartBanner() {
  const items = useCartStore((s) => s.items);
  const clear = () => useCartStore.setState({ items: [] });
  return <button onClick={clear}>{items.length}</button>;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `const useCartStore = create(...)` (from `zustand` or `zustand/vanilla`) | tracks reads and writes against `client-store:useCartStore` in `suss ask` and `suss check` |
| `useCartStore((s) => s.items)` | a read of `items` on `client-store:useCartStore` (or all fields when `(s) => s` returns the whole state) |
| `useCartStore.getState()`, `useCartStore.subscribe(listener)` | a read on `client-store:useCartStore` |
| `useCartStore.setState({ items: [], coupon: null })` | a write of `items` and `coupon` on `client-store:useCartStore` |

## Options

This pack doesn't take any options.

## What it can't read

- Stores created with TypeScript's curried form (`create<CartState>()((set) => ...)`) aren't traced back to `create`.
- Functional updaters (`useCartStore.setState((s) => ({ items: [...s.items, item] }))`) record a write on the store without field names, and internal `set(...)` calls inside a `create((set) => ...)` initializer aren't recorded as store writes.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-zustand.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
