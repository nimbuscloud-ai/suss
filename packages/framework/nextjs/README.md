# @suss/framework-nextjs

Framework pack for [Next.js](https://nextjs.org/) App Router route handlers, Pages API routes, and Server Actions in TypeScript and JavaScript.

```sh
suss extract -f nextjs
```

Add `-f react` in the same run to read page and client components alongside routes and server actions.

```ts
// app/api/orders/[id]/route.ts
import { NextResponse } from "next/server";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const order = await findOrder(id);
  return order
    ? NextResponse.json(order)
    : NextResponse.json({ error: "not found" }, { status: 404 });
}
```

## What suss reads

| You write | suss records |
|---|---|
| `app/api/orders/[id]/route.ts` exporting `GET` | `GET /api/orders/{id}` (and `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, leaving `(group)` folders out of the URL) |
| `export { listOrders as GET } from "./handlers"` | the route from the file path and export name, reading `listOrders` in its own file |
| `pages/api/orders/[id].ts` exporting `default` | `/api/orders/{id}` matching any HTTP method |
| `NextResponse.json(body, { status })`, `Response.json(...)`, `new Response(...)` | a response with `status` (or 200) and `body` |
| `NextResponse.redirect(url)` | a 307 redirect |
| `notFound()`, `redirect(url)`, `permanentRedirect(url)` from `next/navigation` | a 404, 307 or 308 that ends the path there, in a route handler or in a function it calls |
| `forbidden()`, `unauthorized()` from `next/navigation` | a 403 or 401 at low confidence, because Next.js sends it only with `experimental.authInterrupts` on, and a 500 otherwise |
| `res.status(404).json(body)`, `res.send(body)`, `res.end()` | Pages API responses, using an earlier `res.status(...)` or `res.writeHead(...)` (or 200) |
| `"use server"` at the top of a file or inside a function | a server action summary recording what the function calls, returns, and throws |
| `app/**/page.tsx`, `public/**`, `middleware.ts` / `proxy.ts`, `next.config.*` `rewrites` and `redirects` | non-API paths the app serves, preventing false missing-route findings on callers |

## Route wrappers

```ts
// app/api/orders/route.ts
export const POST = requireSession(async (req, session) => {
  return NextResponse.json(
    await createOrder(req, session.userId),
    { status: 201 },
  );
});
```

When a route file wraps its handler in a project function such as `requireSession`, suss reads both the inner handler and the wrapper. Responses the wrapper returns before calling the handler (such as a 401 when the caller isn't signed in) are added to the route. If a wrapper comes from an external package, reads extra options from the factory call, or runs code after the handler returns, suss still reads the inner handler and marks the wrapper as unread.

## Options

This pack doesn't take any options.

## What it can't read

- `NextResponse.redirect(url, 301)` (passing a status code or init object as the second argument) is always recorded as a `307` redirect.
- When `notFound()` or another of these calls is inside an expression, such as `order ?? notFound()`, suss records its status and leaves the condition off the path that goes on.
- When a route file re-exports handlers built inside an external library (such as `export { GET, POST } from "@/auth"` from NextAuth), suss skips the route because its handler body isn't in your project.
- When a `"use server"` action is built through a library builder (such as `client.schema(s).action(...)`), suss can't follow the export to the function it runs.
- When a project helper wraps a `"use server"` action, suss reads the inner function without merging redirects or responses from the wrapper around it.
- When `next.config.*` sets `basePath`, `i18n`, `pageExtensions`, or `exportPathMap`, suss turns off missing-route checks for that app rather than guessing the shifted URLs.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nextjs.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
