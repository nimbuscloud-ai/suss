# @suss/framework-express

Framework pack for [Express](https://expressjs.com/). It finds the routes an app or a router registers, and reads the status and body each handler sends back through Express's response methods.

```ts
import express from "express";

const app = express();
const router = express.Router();

router.post("/", validate, asyncHandler(login), respond);
```

## What this package is

`@suss/framework-express` exports a `PatternPack`, which is data the adapter reads. It covers:

- **Discovery**: calls to `get`, `post`, `put`, `delete` and `patch` on a router from `express.Router()`. Both import spellings work: `import { Router } from "express"` with `Router()`, and `import express from "express"` with `express.Router()`. The same goes for the app, `express()`. A function the app is passed to, `function api(server: express.Express)`, registers on that app, and so does one whose parameter is typed `Application`.
- **Wrappers**: middleware registered around the routes. `app.use(fn)` runs for the routes registered after it. When `fn` takes four arguments it is an error handler instead, and Express calls it only for a request that threw, passing the thrown value as its first parameter, for the routes registered before it. The number of parameters is the only way to tell the two apart. `app.use("/api", router, handleErrors)` mounts the router and registers the handler in one call. A route on a mounted router gets the app's middleware and error handlers by the same rule, compared against the call that mounts the router. A route registered inside a helper, `registerRoutes(app)`, comes where the helper is called. Where suss can't put a middleware and a route in order, the middleware still applies, at low confidence. Each middleware gets a summary of its own, which is where the status it sends is recorded, and every route it runs for points at it. A route can also list its own. In `router.post("/", validate, asyncHandler(login), respond)`, the first two run before `respond`, and suss reads each as a middleware of that route, inside whatever the app registers. A middleware that several routes share has one summary, and each of those routes points at it. One with no name of its own is named after what it is written in: `requires` for the function that `requires("admin")` returns. When it is written in the route's own call, its name has the route in it too, as in `asyncHandler@POST /login`.
- **Errors nothing handles**: when no error handler responds, Express sends the thrown value's `status`, or else its `statusCode`, or else 500.
- **Async routes**: Express 4 drops a rejected promise, so a throw in an async route reaches no error handler there. suss reads the Express version from package.json. On Express 4 the throw stays a throw with low confidence, unless the app's own package imports `express-async-errors`, or the route is wrapped in `express-async-handler` or in a wrapper of its own that passes the rejection to `next`. A route in a wrapper suss can't read gets low confidence on either version, since the wrapper may catch the rejection itself.
- **Terminals**: `res.status(N).json(body)`, `res.json(body)`, `res.sendStatus(N)`, `res.redirect()`, and `throw`.
- **Input mapping**: the positional parameters `(req, res, next)`, each with its role.
- **Request spelling**: the parts of the request a handler reads, `request.headers`, `request.query`, `request.params` and `request.body`, each by the field it wants. suss compares a boundary intent's `receives` block against those reads.
- **Project helpers**: before extraction, suss reads any function the code passes its app to, and fills in what that function registers at each call site. So `registerCrud(app, "users", h)` and `registerCrud(app, "orders", h)` give both routes.

## Setup

Run `suss extract -f express` against the project. `express` itself does not have to be installed. The pack matches on the import specifier, so it can read a checkout whose dependencies were never fetched, and suss prints a note saying so at the end of the run. If you install the project's dependencies, suss resolves types through Express's own declarations and records more detail on the routes it finds.

## Options

None. `registrationHelpers` used to list the route helpers a project wrote for itself, and the helper reading above replaced it. A config file that still sets it gets a warning saying to delete it, and the run keeps going without it.

## Where it fits in suss

The pack depends only on `@suss/extractor`, for the `PatternPack` type. It has no analysis logic of its own.

## Coverage

![coverage](../../../.github/badges/coverage-express.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).

---

For how framework packs work, see [`docs/packs/what-a-pack-is.md`](../../../docs/packs/what-a-pack-is.md).
