# Design of `@suss/framework-nextjs`

The [README](./README.md) lists what this pack reads for Next.js apps.

## Route discovery and re-exports

Next.js maps URLs from the file tree rather than registration calls. App Router handlers come from `app/**/route.{ts,tsx,js,jsx,mts,mjs}` exports named after HTTP verbs (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`), with `[param]` segments normalized to `{param}` and parenthesized route-group directories dropped. Pages API routes come from `pages/api/**` `default` exports with `method: "*"` so they pair against whichever verb a caller sends.

When a route file re-exports a function from another module (`export { listOrders as GET } from "./handlers"`) or exports a single function under two verbs, each export keeps the route file's URL and verb while reading the underlying function body. App Router handlers only match Web `Response` / `NextResponse` terminals because their second parameter is the route context, whereas Pages API handlers also match Express-style `res.status(...).json(...)` and `@suss/runtime-node` response writes on their second parameter.

## Route wrappers

Many Next.js projects wrap route exports in an authentication or logging helper:

```ts
export const POST = requireSession(async (req, session) => {
  return NextResponse.json(await createOrder(req, session.userId), { status: 201 });
});
```

The route summary reads the inner handler passed to `requireSession` and records each surrounding wrapper under `metadata.wrappers.applied`, outermost first. When a project factory returns a closure that checks a condition and then calls `handler(...)` as its last step, that closure gets a separate summary named after the factory call (`requireSession(handler)`), and its early-exit responses (such as a 401) merge into the route's transitions like middleware.

Three kinds of wrapper are recorded in `metadata.wrappers.applied` without a summary behind them:

- A closure that continues running code after `handler(...)` returns, because post-processing can alter the response status or body.
- A factory closure that branches on per-route factory options (`requireSession(handler, { role: "admin" })`), because its outcomes vary by call site.
- A wrapper imported from an external package whose body isn't in the project.

When any applied wrapper lacks a summary, `@suss/checker` skips findings that require knowing the complete set of statuses the route can return.

## The function in front of the routes

Next.js runs one function in front of every route: `proxy` in `proxy.ts`, or `middleware` in `middleware.ts`, where a default export does as well. The file is in the folder that contains `app` or `pages`, and a file of that name anywhere else is an ordinary module. No code registers the function, so the pack declares it with `runsInFrontOf` on a `fileConvention` pattern, and the adapter matches it with each route by folder and by `config.matcher`.

The function gets a summary of its own. Its responses are added to each route it covers, and `NextResponse.next()`, `NextResponse.rewrite(url)` and returning nothing hand the request on. A throw of `redirect()` or `notFound()` there is a 500, because Next.js reads those errors only under `app`.

A matcher is a path-to-regexp pattern, and a route's path has parameters in it. suss fills the parameters with a word, a number and an id, and tries the matcher on each of them. When it matches all of them, the route is covered. When it matches some, such as `/api/orders/:id(\\d+)`, the responses have low confidence.

The two names have separate version ranges. Next.js 16 renamed `middleware` to `proxy` and still runs either, and a build fails when a project has both. A function in `middleware.ts` could only redirect or rewrite before 13.1.

## Functions that throw a status

`redirect`, `permanentRedirect`, `notFound`, `forbidden` and `unauthorized` in `next/navigation` throw an error that Next.js turns into a status. What it sends depends on where the throw gets out, so the pack has three lists of patterns for them:

| Where the throw gets out | What Next.js sends |
|---|---|
| A route handler under `app` | 307, 308, 404, 403 and 401 |
| A server action | For a redirect, version 16 sends 303 when a form is posted without JavaScript, and 200 when the browser calls the action and navigates itself. The other three send their own status. |
| A pages API handler, `proxy.ts` | 500, because only code under `app` reads these errors |

A helper has the statuses of a route handler, since suss reads it once for all its callers. A server action's redirect has no status, because the request decides which one it is.

The statuses for a route handler are right from these versions on, and each pattern has its range in `versions`:

| Function | From | Before that |
|---|---|---|
| `notFound` | 13.2, which added route handlers | |
| `redirect` | 13.4.3 | a route handler sent 302 |
| `permanentRedirect` | 13.5.4 | 13.5.0 added it, and a route handler sent 307 |
| `forbidden`, `unauthorized` | 15.1, which added them | |

The pack doesn't read `next.config.*` for `experimental.authInterrupts`, so 403 and 401 have low confidence with that setting as the reason.

## Server actions

`"use server"` functions are discovered with `@suss/recognize`'s `marked` pattern (`scopes: ["module", "function"]`, `name: ["assignedName", "countInFile"]`) and become `action` units bound by module and export name:

- A `"use server"` directive at the top of a file turns every exported function (including export lists and re-exports) into an action. A default export is named `default` to match how client modules import it.
- When an action export is built by a project wrapper (`export const checkout = withTeam(async (formData, team) => ...)`), resolution unwraps to the inner function whenever the wrapper's returned closure calls it directly. If the returned closure calls a different helper (such as a cache wrapper), the summary reads the returned closure instead.
- A `"use server"` directive inside a function body marks that function alone. Anonymous inline actions (such as `<form action={async () => { "use server"; ... }}>`) are named `serverAction#0`, `serverAction#1`, and so on in file order.
- Form actions often finish with `redirect(...)` or fall off the end of their body without returning a value. `ACTION_TERMINALS` includes `functionFallthrough` alongside `returnStatement` and `throwExpression` so fallthrough paths keep every database and HTTP effect the action ran.

## Paths served beside API routes

`SERVED_BESIDE` declares `app/**/page.*`, App Router metadata files (`sitemap`, `robots`, `manifest`, `icon`, `apple-icon`, `opengraph-image`, `twitter-image`, `favicon`), `pages/**`, `public/**`, `middleware.*` / Next 16 `proxy.*` matchers, and `rewrites` / `redirects` in `next.config.*`. Missing-route checks consult those paths before flagging a client call inside the app. A matcher is listed only when the function in that file rewrites requests or sends a success. It's listed with a doubt when the function redirects some requests or has a part suss couldn't read. If `next.config.*` sets `basePath`, `i18n`, `pageExtensions`, or `exportPathMap`, every URL in the app can shift in ways the static rules don't replay, and missing-route checks stand down for that app.

### Functions the config goes through

`CONFIG_WRAPPERS` lists the library functions that a `next.config` file passes its object through. Each entry says which argument is the config, which versions of the library the entry is right for, and which paths the function adds. They were read in the code each library publishes, one copy for every major version of the range.

The same list is in the pack's `transparentWrappers`, so the shared rules follow a call of one of them to the object. `withPlausibleProxy(options)(config)` takes the config in a second call, and `curried` on its entry says so.

- suss doesn't know which version a project has. When two entries describe the same function, the paths of both count.
- An entry is only for a function that returns the config it was given. A function that isn't listed may add routes, so it stays out of the shared rules. The adapter still reads the object it was passed and adds a `wrapper` entry, which gives a missing-route finding low confidence.
- `nextra` sends `/:path*/_meta` to `/404`. Such a rewrite doesn't serve anything, so the list leaves it out.
