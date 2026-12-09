---
title: Callbacks and rendered props
description: Declare scheduled callbacks and UI event handlers with callbacks, renderedProps and subUnitsOf.
---

# Callbacks and rendered props

Some library calls take a function and run it later, outside the surrounding function's return path. Examples include `setTimeout`, TanStack Query's `useQuery`, React's `useEffect`, and JSX event props like `<button onClick={...}>`.

Use `callbacks` for library calls that accept a callback argument or options property. Use `renderedProps` for functions passed as attributes on rendered JSX elements.

## `callbacks`

A `callbacks` chain has three parts:

1. `.methods(table)` lists the methods that take a callback and where to find it. Each entry takes one `CallbackPick` or an array tried in order:
   - `{ written: "callback", at: 0 }` matches position 0 only when the caller wrote a function or function name there, skipping options objects or `undefined`.
   - `{ written: "argument", at: 0 }` treats whatever is at position 0 as the callback and records an unread reason when it isn't a function or name.
   - `{ written: "here", at: 0, property: ["queryFn"] }` reads a property on an options object at position 0.
   - `{ written: "block" }` matches a Ruby block passed to the call.
   - Add `delay: { at: 1 }` on timer methods that take a delay argument.
2. `.schedules({ via: "asWritten", unread: { missing, other } })` records a `schedule` effect on the enclosing unit pointing at the callback. Leave `.schedules(...)` off when the chain should only split inline callbacks into separate units without adding a schedule effect (as React's `useEffect` does).
3. `.unitWhenInPlace({ kind, name, countedAs, metadata, inputs })` turns an inline callback into a separate sub-unit. Its effects, returns and outbound calls appear on a separate summary instead of the parent's.

### Sub-unit naming parts

`name` is a list of parts joined to form the sub-unit's name:

| Part | Produces |
|---|---|
| `"parent"` | The enclosing unit's name, such as `TicketCard` |
| `"callee"` | The call or JSX tag name, such as `useQuery`, `setTimeout` or `button` |
| `"countPerCallee"` | Index `#0`, `#1` per callee inside the parent (`TicketCard.useQuery#0`) |
| `"countInParent"` | Index across every claim from this chain, prefixed by `countedAs` (`TicketCard.effect#0`) |
| `"prop"` | The JSX attribute name (`onClick`) |
| `"written"` | The identifier handed to the JSX attribute (`handleSave`) |
| `"countOnCollision"` | Appends `#N` only when two claims would share a name |

## `renderedProps`

`renderedProps({ matching })` scans every JSX element a component renders and matches attributes whose name fits the regular expression in `matching`, such as `"^on[A-Z]"` for React event handlers.

- `.unitWhenInPlace(spec)` claims inline arrow functions and function expressions (`<button onClick={() => ...}>`).
- `.unitWhenNamedInParent(spec)` claims functions defined inside the component body and passed by name (`<button onClick={save}>`).

Packs that assemble their `PatternPack` by hand pass their `callbacks` and `renderedProps` chains to `subUnitsOf([...])` to fill the `subUnits` field. `pack()` wires `subUnits` automatically.

## TypeScript: React, TanStack Query and Node timers

Here are the three declarations that read a React component using `useQuery`, `useEffect`, `setTimeout` and `onClick`:

```ts
import {
  anyOf,
  callbacks,
  constructedFrom,
  global,
  imported,
  renderedProps,
  subUnitsOf,
} from "@suss/recognize";

// TanStack Query hooks: schedule effect + inline sub-unit
const QUERY_HOOKS = callbacks({
  client: constructedFrom("@tanstack/react-query", "react-query"),
})
  .methods({
    useQuery: {
      callback: [
        { written: "here", at: 0, property: ["queryFn"] },
        { written: "callback", at: 1 },
        { written: "here", at: 1, property: ["queryFn"] },
      ],
    },
  })
  .schedules({
    via: "asWritten",
    unread: {
      missing: "missing-query-function",
      other: "non-literal-query-function",
    },
  })
  .unitWhenInPlace({
    kind: "scheduled-callback",
    name: ["parent", "callee", "countPerCallee"],
  })
  .example('useQuery({ queryKey: ["tickets"], queryFn: fetchTickets })');

// React useEffect: inline sub-unit with dependency metadata
const EFFECTS = callbacks({
  client: anyOf(
    constructedFrom({ from: ["react"], named: ["useEffect"] }),
    imported({ from: ["react"], named: ["default", "*"] }),
  ),
})
  .methods({ useEffect: { callback: { written: "callback", at: 0 } } })
  .unitWhenInPlace({
    kind: "handler",
    name: ["parent", "countInParent"],
    countedAs: "effect",
    metadata: {
      react: {
        kind: { reads: "text", text: "effect" },
        component: { reads: "parent" },
        index: { reads: "count" },
        deps: { reads: "argumentItems", at: 1 },
      },
    },
  })
  .example("useEffect(() => { document.title = label; }, [label])");

// React event props: inline and parent-scoped handlers
const HANDLERS = renderedProps({ matching: "^on[A-Z]" })
  .unitWhenInPlace({
    kind: "handler",
    name: ["parent", "callee", "prop", "countOnCollision"],
    inputs: [{ position: 0, role: "event" }],
  })
  .unitWhenNamedInParent({
    kind: "handler",
    name: ["parent", "written"],
    inputs: [{ position: 0, role: "event" }],
  })
  .example("<button onClick={() => archive(id)}>Archive</button>");

// Node timers: global origin + schedule effect + inline sub-unit
const TIMERS = callbacks({ client: global("setTimeout", "setInterval") })
  .methods({
    setTimeout: { callback: { written: "argument", at: 0 }, delay: { at: 1 } },
    setInterval: { callback: { written: "argument", at: 0 }, delay: { at: 1 } },
  })
  .schedules({
    via: "asWritten",
    unread: {
      missing: "missing-callback-argument",
      other: "non-literal-callback",
    },
  })
  .unitWhenInPlace({
    kind: "scheduled-callback",
    name: ["parent", "callee", "countPerCallee"],
  })
  .example("setTimeout(() => flush(), 1000)");
```

<!-- suss:example -->

Component `src/TicketCard.tsx`:

<!-- suss:file src/TicketCard.tsx -->

```tsx
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

export function TicketCard({ id }: { id: string }) {
  const { data } = useQuery({
    queryKey: ["ticket", id],
    queryFn: () => fetch(`/api/tickets/${id}`).then((r) => r.json()),
  });

  useEffect(() => {
    setTimeout(() => console.log("checked", id), 5000);
  }, [id]);

  return (
    <button
      onClick={() => fetch(`/api/tickets/${id}/archive`, { method: "POST" })}
    >
      {data?.title}
    </button>
  );
}
```

Extract with `react`, `react-query`, `fetch` and `node`:

```bash
suss extract --dir src -f react -f react-query -f fetch -f node -o summaries.json
suss inspect summaries.json
```

```
TicketCard.tsx
├─ TicketCard  (react component | line 4)
│      -> render
│        <button onClick={() => fetch(`/api/tickets/${id}/archive`, { method: "POST" })} ...>
│          {data?.title}
│        </button>
│        + useQuery
│        + TicketCard.effect#0 →
│
├─ GET /api/tickets/{id}  (fetch client | line 7)
│      -> return Promise<any>
│        + fetch
│        + r.json
│        + fetch(`/api/tickets/${id}`).then
│
├─ TicketCard.useQuery#0  (reachable scheduled-callback | line 7 | confidence: medium)
│      -> return Promise<any>
│        + fetch
│        + r.json
│        + fetch(`/api/tickets/${id}`).then
│
├─ TicketCard.effect#0  (react useEffect [id] | line 10 | confidence: medium)
│      -> return
│        + setTimeout
│
├─ TicketCard.setTimeout#0  (reachable scheduled-callback | line 11 | confidence: medium)
│      -> return undefined
│        + console.log
│        + writes io:stdout
│
├─ POST /api/tickets/{id}/archive  (fetch client | line 16)
│      -> return Promise<Response>
│        + fetch
│
└─ TicketCard.button.onClick  (react handler | line 16 | confidence: medium)
       -> return Promise<Response>
         + fetch

7 summaries.
```

Each callback became a separate unit under `TicketCard.tsx`:

- `TicketCard.useQuery#0` owns the `fetch` inside `queryFn`, and the `fetch` pack binds it to `GET /api/tickets/{id}`.
- `TicketCard.effect#0` records its dependency array (`[id]`) and schedules `TicketCard.setTimeout#0`, which owns the `console.log` write to `io:stdout`.
- `TicketCard.button.onClick` owns the click handler's `POST /api/tickets/{id}/archive` request.
