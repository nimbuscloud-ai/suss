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
| `NextResponse.json(body, { status })`, `Response.json(...)`, `new Response(...)`, `new NextResponse(...)` | a response with `status` (or 200) and `body` |
| `NextResponse.redirect(url)` | a 307 redirect |
| `notFound()`, `redirect(url)`, `permanentRedirect(url)` from `next/navigation` | a 404, 307 or 308 that ends the path there, in a route handler or in a function it calls |
| `forbidden()`, `unauthorized()` from `next/navigation` | a 403 or 401 at low confidence, because Next.js sends it only with `experimental.authInterrupts` on, and a 500 otherwise |
| `res.status(404).json(body)`, `res.send(body)`, `res.end()` | Pages API responses, using an earlier `res.status(...)` or `res.writeHead(...)` (or 200) |
| `"use server"` at the top of a file or inside a function | a server action summary recording what the function calls, returns, and throws |
| `proxy.ts` or `middleware.ts` beside `app` or `pages` | what it sends itself, such as a 401, on every route its `matcher` covers |
| `app/**/page.tsx`, `public/**`, `next.config.*` `rewrites` and `redirects`, and a `proxy.ts` or `middleware.ts` that may serve a request itself | non-API paths the app serves, preventing false missing-route findings on callers |

## Proxy and middleware

```ts
// proxy.ts
export const config = { matcher: "/api/orders/:path*" };

export function proxy(request: NextRequest) {
  if (!request.headers.get("authorization")) {
    return Response.json({ message: "sign in first" }, { status: 401 });
  }
}
```

`GET /api/orders/{id}` gets this 401 beside its own responses, and `GET /api/health` doesn't. The 401 has low confidence, with the reason, in two cases:

- The matcher covers some of the route's paths, tests a header or a cookie with `has` or `missing`, or isn't written out in the file.
- The function tests `request.nextUrl.pathname` or `request.url` before it sends the 401. suss doesn't work out which routes pass that test.

The function above never serves a route that isn't there, so `check` reports a client's call to `/api/orders/archive` when no route takes it. A function that calls `NextResponse.rewrite` or sends a success may serve that call, and then `check` leaves it out. When the function redirects some requests, or suss couldn't read all of it, the report is at low confidence.

## Next.js versions

These rules changed between versions. suss reads every project by the newest one, whatever version it uses.

| Rule | Right for |
|---|---|
| `proxy.ts` runs in front of the routes | 16 |
| `middleware.ts` may send a response itself | 13.1 to 16 |
| `notFound()` sends 404 in a route handler | 13.2 to 16 |
| `redirect()` sends 307 in a route handler | 13.4.3 to 16 |
| `permanentRedirect()` sends 308 in a route handler | 13.5.4 to 16 |
| `forbidden()` and `unauthorized()` | 15.1 to 16 |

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

## Config wrappers

```ts
// next.config.ts
const config = {
  async rewrites() {
    return [{ source: "/old-orders", destination: "/orders" }];
  },
};

export default withSentryConfig(withMDX(config), { tunnelRoute: "/errors" });
```

suss reads `config` behind both calls, so a client that calls `/old-orders` or `/errors` isn't reported for a missing route. These functions add paths of their own:

| Function | Versions | Paths it adds |
|---|---|---|
| `withSentryConfig` from `@sentry/nextjs` | 7 to 10 | its `tunnelRoute` option |
| `withPlausibleProxy` from `next-plausible` | 3 and 4 | the script and the event path, with the options that move them |
| `withAxiom`, `withAxiomNextConfig` from `next-axiom` | 0.18 to 1 | `/_axiom/web-vitals`, `/_axiom/logs` |
| `withBetterStack`, `withLogtail` and their `NextConfig` forms from `@logtail/next` | 0.5 | `/_betterstack/web-vitals`, `/_betterstack/logs` |
| `withHighlightConfig` from `@highlight-run/next` | 7.9 | `/highlight-events`, `/v1/traces`, `/v1/metrics`, `/v1/logs` |
| `withBotId` from `botid` | 1.5 | the two paths under its own prefix |
| `withVercelToolbar` from `@vercel/toolbar` | 0.2 | `/.well-known/vercel-toolbar/*` |

The pack also knows functions that don't add a path, such as those of `@next/mdx`, `@next/bundle-analyzer`, `next-intl`, `next-pwa`, `nextra`, `next-transpile-modules` and `@vanilla-extract/next-plugin`, and it reads the list `withPlugins` from `next-compose-plugins` takes. With any other function, a call to a missing route is reported at low confidence, with the function's name in the reason.

## Options

This pack doesn't take any options.

## What it can't read

- `NextResponse.redirect(url, 301)` (passing a status code or init object as the second argument) is always recorded as a `307` redirect.
- When `notFound()` or another of these calls is inside an expression, such as `order ?? notFound()`, suss records its status and leaves the condition off the path that goes on.
- When a library builds the function in `proxy.ts`, such as `export default authMiddleware()`, each route it covers has a gap. `check` then reports a client's read of an unknown error field as a note instead of an error, because the library may send that field.
- When a function in `proxy.ts` calls a helper that returns a response or null, suss doesn't read the helper's responses, and the function has a gap.
- When a route file re-exports handlers built inside an external library (such as `export { GET, POST } from "@/auth"` from NextAuth), suss skips the route because its handler body isn't in your project.
- When a `"use server"` action is built through a library builder (such as `client.schema(s).action(...)`), suss can't follow the export to the function it runs.
- When a project helper wraps a `"use server"` action, suss reads the inner function without merging redirects or responses from the wrapper around it.
- When `next.config.*` sets `basePath`, `i18n`, `pageExtensions`, or `exportPathMap`, suss turns off missing-route checks for that app rather than guessing the shifted URLs. It does the same when the config spreads an object it can't follow, or builds its rewrites in a loop.
- When a rewrite or a redirect has conditions (`has` or `missing`), or suss can read only part of its `source`, suss can't say whether it serves a call. If no route or other rule serves that call, `check` reports it at low confidence and says which rule may serve it.
- When a `next.config.*` puts `tunnelRoute` under a `sentry` key, as version 7 of `@sentry/nextjs` allows, suss doesn't read that path.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nextjs.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
