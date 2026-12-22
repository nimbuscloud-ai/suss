# @suss/framework-react-query

Framework pack for [TanStack Query](https://tanstack.com/query) (`@tanstack/react-query` and `react-query`) hooks in TypeScript and JavaScript.

```sh
suss extract -f react -f react-query -f fetch
```

Pass `-f react-query` alongside `-f react` and a client pack (such as `-f fetch` or `-f axios`) so HTTP calls inside `queryFn` and `mutationFn` stay connected to the component that runs them.

```tsx
import { useQuery } from "@tanstack/react-query";

export function OrdersList() {
  const { data } = useQuery({
    queryKey: ["orders"],
    queryFn: async () => {
      const res = await fetch("/api/orders");
      return res.json();
    },
  });

  return <div>{data?.length ?? 0}</div>;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `useQuery({ queryKey, queryFn })`, `useSuspenseQuery`, `useInfiniteQuery`, `useSuspenseInfiniteQuery` | links the calling component or hook to `queryFn` (from `@tanstack/react-query` or v3 `react-query`, including aliases and project re-exports) |
| `useMutation({ mutationFn })` | links the calling component or hook to `mutationFn` |
| `queryFn: async () => { ... }` or `queryFn() { ... }` | extracts the inline callback as a sub-summary under the component so client packs (`-f fetch`, `-f axios`) attach its HTTP calls to the component |
| `queryFn: fetchOrders` | follows the named function to its summary in `suss check` and `suss ask` |
| `useQuery(["orders"], fetchOrders)`, `useMutation(saveOrder)` | reads v3 positional query and mutation callbacks the same way |

## Options

This pack doesn't take any options.

## What it can't read

- `useQueries(...)` and options built with `queryOptions(...)` or passed from a variable (`useQuery(ordersOptions)`, `useMutation(saveOptions)`) aren't linked to their callback function on the calling component.
- `queryKey` values aren't recorded, and components sharing a cache key aren't paired with each other by key.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-react-query.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
