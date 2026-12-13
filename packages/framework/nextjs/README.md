# @suss/framework-nextjs

Framework pack for [Next.js](https://nextjs.org/) route handlers. Next.js
takes the route from the file tree, with no registration call, so this
pack finds handlers by where their file lives and reads the route from
its path.

```ts
// app/api/orders/[id]/route.ts
export async function GET(request: Request, { params }) {
  return NextResponse.json(await findOrder(params.id));
}
```

## What this package is

`@suss/framework-nextjs` exports a `PatternPack`, which is data the
adapter reads. It covers:

- **Discovery** by file convention: `app/**/route.ts` exporting `GET`,
  `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD` or `OPTIONS`, and
  `pages/api/**` exporting a default handler.
- **Routes** from the path. `app/api/orders/[id]/route.ts` serves
  `/api/orders/{id}`. A directory in parentheses groups files and does
  not appear in the URL. A catch-all is named after its parameter.
- **Terminals**: `NextResponse.json`, `Response.json`, `new Response`,
  `NextResponse.redirect`, and `throw`. An app-router handler is read
  with these alone, since its second parameter is the route context. A
  pages handler also sends with `res.json(body)`, `res.send(body)` and
  `res.end()`, after `res.status(n)` or not, and with a stream piped
  into `res`. A status set on a line of its own with `res.status(n)`,
  `res.writeHead(n)` or `res.statusCode = n` is the one the next send
  sends.
- **Input mapping**: the request first, the route context second.

A route found here pairs with a client that calls the same URL. It also
pairs with a provider in another framework that serves it, since
`/api/orders/{id}` and `/api/orders/:id` compare equal.

## A handler the route file does not write

A route file can export a handler from another module, as `export { GET }
from "./handlers"` or `export { listOrders as GET }`, or export what a
factory returns, as `export const GET = withAuth({ handler })`. The route
still comes from the route file's path and the name it exports. The
summary reads the function the export comes down to: the handler itself,
or the function the factory returns when the factory wraps its argument
in a function of its own. One handler exported as both `GET` and `POST`
gives two routes.

## A handler inside a wrapper

Most apps write every route through a wrapper that checks the caller or
logs the request:

```ts
// lib/auth/workspace.ts
export const withWorkspace = (handler) =>
  withAxiomBodyLog(async (req, ctx) => {
    if (!(await getSession())) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    return handler({ req, ... });
  });

// app/api/links/route.ts
export const POST = withWorkspace(async ({ req }) => { ... });
```

The summary of `POST /api/links` reads the function the route passes to
the wrapper, and records each wrapper around it under
`metadata.wrappers.applied`, outermost first. A closure the project's
own factory hands back, here the one passed to `withAxiomBodyLog`, gets
a summary of its own named after the call, `withWorkspace(handler)`. Its
call to `handler` is where the route's function runs, so its other
outcomes, the 401 here, are added to the route the same way middleware
is. A closure that keeps going after `handler` returns, such as one that
logs the response first, is recorded with no summary, since it can
change what the route sends in ways the run does not follow. So is one
that reads the factory's options, `withWorkspace(handler, {
requiredPermissions })`, since what it sends depends on what each route
passes. A wrapper a library builds, such as `withAxiomBodyLog` from
`createAxiomRouteHandler`, has no body the run can read. It is recorded
with no summary behind it, and the checker then leaves out any finding
that needs every status the route can send.

## Pages handlers and server actions

A `pages/api` handler is one default export that switches on
`req.method` inside, so it serves every method. The pack records its
method as `*`, and pairing matches it against whichever method a caller
uses.

A `"use server"` directive turns a function into an endpoint that a
client component calls as if it were local, while the runtime sends a
POST. The pack makes each such function an `action` unit, so its
summary shows what a button press runs on the server. It finds them
with a [`marked`](../../../docs/packs/patterns/discovery.md#marked) discovery
pattern, which binds each action as a call of its module under the
action's name.

A directive at the top of a file makes every function the file exports
an action, named by the name it is exported under. A default export is
`default`, whatever its declaration is called, since that is how a
client imports it. An export list and a re-export count the same way.
An export a project helper builds is an action too:

```ts
"use server";

export const checkout = withTeam(async (formData, team) => { ... });
export const getHistory = cached(async (userId) => { ... }, ["history"]);
```

The summary of `checkout` reads the function handed to `withTeam`,
since the closure `withTeam` returns calls it. `cached` returns a
closure that calls a cached copy instead, so the summary of
`getHistory` reads that closure.

An action that returns nothing, such as one that ends in `redirect`,
still gets a transition when it runs off its end, and that transition
lists what the action called on the way.

A directive inside a function marks that function alone, exported or
not, nested in another function or a method of a class. An anonymous
one, such as `<form action={async () => { "use server"; ... }}>`, is
named `serverAction#0`, `serverAction#1` and so on, in the order the
file writes them.

## What it does not cover yet

- **Page components.** `@suss/framework-react` already reads those.
- **An action a library builds**, such as next-safe-action's
  `client.schema(s).action(async () => { ... })`. The library's
  `action` method has no body in the project, so nothing says which
  function the export runs.
- **What a project helper does around an action.** The summary of
  `checkout` above leaves out anything `withTeam` does before it calls
  the function, such as a redirect when nobody is signed in. A route's
  summary adds what its wrapper sends, and an action's does not yet.
- **A route a library serves.** NextAuth's route file is
  `export { GET, POST } from "@/auth"`, where those names come from
  destructuring the library's own return value, or `export { handler as
  GET }` over `const handler = NextAuth(options)`. No function in the
  project serves that route, so nothing is reported for it.

## Where it fits in suss

The pack depends on `@suss/extractor` for the `PatternPack` type, and
on `@suss/recognize` to describe its `marked` pattern in the pack health
report. It has no analysis logic of its own.

## Coverage

![coverage](../../../.github/badges/coverage-nextjs.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).

---

For how framework packs work, see [`docs/packs/what-a-pack-is.md`](../../../docs/packs/what-a-pack-is.md).
