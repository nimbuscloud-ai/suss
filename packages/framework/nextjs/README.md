# @suss/framework-nextjs

Framework pack for [Next.js](https://nextjs.org/) App Router route handlers, Pages API routes, and Server Actions in TypeScript and JavaScript.

```sh
suss extract -f nextjs
```

```ts
// app/api/orders/[id]/route.ts
import { NextResponse } from "next/server";

export async function GET(
  request: Request,
  { params }: { params: { id: string } },
) {
  const order = await findOrder(params.id);
  return order
    ? NextResponse.json(order)
    : NextResponse.json({ error: "not found" }, { status: 404 });
}
```

## What suss reads

| You write | suss records |
|---|---|
| `app/api/orders/[id]/route.ts` exporting `GET` | `GET /api/orders/{id}` (and `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`; parenthesized route groups like `(shop)` stay out of the URL) |
| `export { listOrders as GET } from "./handlers"` | the route from the file path and export name, reading the underlying function across re-exports |
| `pages/api/orders/[id].ts` exporting `default` | `* /api/orders/{id}`, matching whichever HTTP method a caller sends (`index` is dropped from the URL) |
| `NextResponse.json(body, { status })`, `Response.json(...)`, `new Response(...)` | a response with `status` (or 200 when `status` isn't set) and `body` |
| `NextResponse.redirect(url)` | a 307 redirect |
| `res.status(404).json(body)`, `res.send(body)`, `res.end()` | Pages API responses, using the status from `res.status(...)`, `res.writeHead(...)`, or `res.statusCode = ...` (or 200) |
| `"use server"` at the top of a file or inside a function | a server action unit for each exported function (or for that function alone), recording its returns, throws, and calls |
| `app/**/page.tsx`, `public/**`, `middleware.ts` / `proxy.ts`, `next.config.*` `rewrites` and `redirects` | paths the app serves alongside its API routes, checked when matching callers for missing routes |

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

- Page components are read by `@suss/framework-react` (`-f react`), not by this pack.
- When a route file re-exports handlers built inside an external library (such as `export { GET, POST } from "@/auth"` from NextAuth), suss skips the route because its handler body isn't in your project.
- When a `"use server"` action is built through a library builder (such as `client.schema(s).action(...)`), suss can't follow the export to the function it runs. When a project helper wraps an action, suss reads the inner function without merging redirects or responses from the wrapper.
- When `next.config.*` sets `basePath`, `i18n`, `pageExtensions`, or `exportPathMap`, suss turns off missing-route checks for that app rather than guessing the shifted URLs.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nextjs.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
