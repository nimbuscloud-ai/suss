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

- **Discovery**: calls to `get`, `post`, `put`, `delete` and `patch` on a router from `express.Router()`. Both import spellings work: `import { Router } from "express"` with `Router()`, and `import express from "express"` with `express.Router()`. The same goes for the app, `express()`. A function the app is passed to, `function api(server: express.Express)`, registers on that app, and so does one whose parameter is typed `Application` or has no type. Its file doesn't have to import Express, and neither does a file that imports the app from the one that builds it. The app can also be on an object that file exports, as in `module.exports = { app }` or `export default { app }`. suss doesn't follow an app into another file from a class field, or from an object that is passed to a function, `routes({ app, db })`. A route whose path suss can't read, such as a list of paths, a regular expression or a constant from a package that isn't installed, keeps its method and has a gap that says so.
- **Mounts**: `app.use("/api", router)` puts `/api` in front of the router's routes. `router.get("*")` gives `/api/*`, which covers `/api` and everything below it. A router mounted at two paths gives each route twice, once for each path, and so does `app.use(["/v1", "/v2"], router)`. Mounts made in a loop over a list written in the source, with `forEach`, `for...of`, `map` or `Object.entries`, give one mount per entry. The routes get low confidence when something may change that list: it's exported, or its file does more than read, sort, spread or loop over it, as in `routes.push(entry)` or `check(routes)`. If suss can't read a mount's prefix, as in `app.use(config.basePath, router)`, the router's routes keep the path they're written with, at low confidence. If it can't tell which router is mounted, as in `app.use(...loadRouters())`, the same goes for the routes on every router with no other mount. The reason gives the file and line of the mount. A route written with only parameters, such as `/:id`, or with `/`, gets no path there, because it would pair with calls meant for other routes. When a function of yours makes the routers, as in `const users = makeRouter("users")`, each call gives a router with its own mounts. A mount in a test counts only for a router the test makes. In `app.use(cors(), router)`, suss needs the package's types to be sure that `cors()` is middleware and not the path. Without them, as before `npm install`, it takes `cors()` to be middleware and gives the router's routes low confidence.
- **Route files loaded from a folder**: `for (const file of fs.readdirSync("routes")) app.use(require(`./routes/${file}`))` mounts the router of every file in the folder, and `require(...)(app)` in such a loop passes the app to each. suss lists the folder, applies the loop's own conditions, and reads a prefix made from the file's name. It follows `glob`, `fast-glob`, `globby`, `import.meta.glob` and `require.context` too, and a function that calls itself for the folders below. It can't do this when the folder comes from the environment or from another file, or for a class that the loop makes an object of, as in `new Route().mount(app)`.
- **Wrappers**: middleware registered around the routes. `app.use(fn)` runs for the routes registered after it. When `fn` takes four arguments it is an error handler instead, and Express calls it only for a request that threw, passing the thrown value as its first parameter, for the routes registered before it. The number of parameters is the only way to tell the two apart. `app.use("/api", router, handleErrors)` mounts the router and registers the handler in one call. A route on a mounted router gets the app's middleware and error handlers by the same rule, compared against the call that mounts the router. When a router is mounted at two paths, the routes at each path get what runs on the way there: in `app.use("/private", requireUser, orders)` followed by `app.use("/public", orders)`, only the `/private` routes get `requireUser`. In `app.use(requireUser, orders)`, with no path, Express runs `requireUser` for everything registered after it, and suss lists it there. If suss can't read the path of a call that mounts a router, the middleware in that call applies to that router's routes alone, at low confidence. Middleware read from a list that something may change, or that is exported, has low confidence too. A route registered inside a helper, `registerRoutes(app)`, comes where the helper is called. Where suss can't put a middleware and a route in order, the middleware still applies, at low confidence. Each middleware gets a summary of its own, which is where the status it sends is recorded, and every route it runs for points at it. A route can also list its own. In `router.post("/", validate, asyncHandler(login), respond)`, the first two run before `respond`, and suss reads each as a middleware of that route, inside whatever the app registers. A middleware that several routes share has one summary, and each of those routes points at it. One with no name of its own is named after what it is written in: `requires` for the function that `requires("admin")` returns. When it is written in the route's own call, its name has the route in it too, as in `asyncHandler@POST /login`.
- **Middleware from packages**: `EXPRESS_MIDDLEWARE` lists what the common ones send, by the versions it was checked with. `passport.authenticate("jwt")` gives a route its 401 and `rateLimit()` its 429. `cors()`, `helmet()` and others that let every request through leave nothing on a route. `express.json()` may send a 400 or a 413, so a client that handles one is right to. NestJS's pack uses the same list. A package on it also counts as one that adds no route, unless `src/packages.ts` says which path it serves.
- **Middleware suss can't read**: a package that isn't on the list, or a function of yours it can't follow. Each route behind one gets a gap, and a client's branch on a redirect or a failure there is dead at low confidence only. From a table, `app.use(guards[mode])`, a route gets what each entry sends, at low confidence. `protect(app)`, where the package registers its own middleware, leaves no gap yet.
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
