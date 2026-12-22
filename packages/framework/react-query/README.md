# @suss/framework-react-query

Framework pack for [TanStack Query](https://tanstack.com/query) (`@tanstack/react-query` and `react-query`) hooks in TypeScript and JavaScript.

```sh
suss extract -f react -f react-query -f fetch
```

Pass `-f react-query` alongside `-f react` and a client pack (such as `-f fetch` or `-f axios`) to record hook calls on your components and extract HTTP requests inside inline `queryFn` and `mutationFn` callbacks.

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
| `useQuery({ queryKey, queryFn })`, `useSuspenseQuery`, `useInfiniteQuery`, `useSuspenseInfiniteQuery` | records the query hook on the calling component or custom hook (from `@tanstack/react-query` or v3 `react-query`, including aliases and project re-exports) |
| `useMutation({ mutationFn })` | records the mutation hook on the calling component or custom hook |
| `queryFn: async () => { ... }` or `queryFn() { ... }` | extracts the inline callback as its own summary (such as `OrdersList.useQuery#0`) so client packs (`-f fetch`, `-f axios`) check its HTTP requests against server routes |
| `queryFn: fetchOrders`, `useQuery(["orders"], fetchOrders)`, `useMutation(saveOrder)` | records the referenced callback name on the component (including v3 positional forms) without adding a call edge to that function |

## Options

This pack doesn't take any options.

## What it can't read

- Named callbacks (`queryFn: fetchOrders`, `mutationFn: saveOrder`) aren't linked by a call edge, and `suss ask` doesn't connect the component summary to an inline callback's HTTP request.
- `useQueries(...)` and options built with `queryOptions(...)` or passed from a variable (`useQuery(ordersOptions)`, `useMutation(saveOptions)`) don't record a TanStack Query hook entry, though an inline `fetch` inside `useQueries` still appears on the component.
- `queryKey` values aren't recorded, components sharing a cache key aren't paired by key, and SWR or RTK Query hooks aren't covered.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-react-query.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
