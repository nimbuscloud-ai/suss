---
title: Discovery and bindings
description: Every DiscoveryMatch variant and BindingExtraction pattern for finding handlers, exports, resolvers, clients and test cases.
---

# Discovery and bindings

Patterns for finding units in source files and deriving each unit's HTTP method, path or channel binding.

## `DiscoveryMatch` variants

Each entry in `discovery` is a `DiscoveryPattern`. Its `match` is one of the variants below, and its other fields say what kind of unit it finds and how that unit's boundary is read.

```typescript
interface DiscoveryPattern {
  kind: string;
  match: DiscoveryMatch;
  bindingExtraction?: BindingExtraction;
  binding?: DeclaredBinding;
  mount?: { method: string; prefixPosition: number; targetPosition: number; servesOnlyMounted?: string[]; slashBefore?: "everyPath" | "wildcard" };
  wraps?: WrapperRegistration;
  requiresImport?: string[];
}
```

| Field | What it does | Default |
|---|---|---|
| `kind` | The kind of unit the pattern finds: `"handler"`, `"loader"`, `"component"` and so on. | required |
| `match` | Which code counts, as one of the variants below. | required |
| `bindingExtraction` | Where a route's HTTP method and path come from. See [`BindingExtraction`](#bindingextraction). | unset |
| `binding` | A queue binding the pattern states outright. See [`binding`](#binding). | unset |
| `mount` | How a router this pattern finds is mounted under a prefix. See [`mount`](#mount). | unset |
| `wraps` | How the framework registers a function that runs around a handler. See [`wraps`](#wraps). | unset |
| `requiresImport` | Runs the pattern only on files that import one of these modules, matched by prefix. An empty array is the deliberate "every file" choice. | unset, which reads every file |

### Routes

#### `registrationCall`

```typescript
{
  type: "registrationCall";
  importModule: string;
  importName: string;
  registrationChain: string[];
}
```

`registrationCall` matches a unit registered through a call chain that starts from an import. Most HTTP frameworks work this way.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The module the import comes from, `"express"` or `"@ts-rest/express"`. | required |
| `importName` | The export the chain starts from, `"express"` or `"initServer"`. | required |
| `registrationChain` | The calls along the chain, ending at the one that takes the handler: `[".get"]` or `[".router"]`. | required |

```ts
const app = express();
app.get("/users/:id", handler);   // importName "express", chain [".get"]
```

The adapter walks each reference to the import, follows the chain, and takes the handler functions off the end of it.

Express, Fastify and Hono all build this through `httpRouteDiscovery`, which emits one pattern per exported name plus the loop pattern below. ts-rest declares it directly, for `initServer().router(contract, handlers)`.

#### `mount`

```typescript
mount?: { method: string; prefixPosition: number; targetPosition: number; servesOnlyMounted?: string[]; slashBefore?: "everyPath" | "wildcard" }
```

On a `registrationCall` pattern, `mount` says how the routable it discovers can itself be mounted under a prefix.

| Field | What it does | Default |
|---|---|---|
| `method` | The method that mounts a sub-router at a prefix, `"use"` or `"route"`. | required |
| `prefixPosition` | Which argument is the prefix. | required |
| `targetPosition` | Which argument is the mounted router or app. | required |
| `servesOnlyMounted` | The exports whose value serves requests only once it is mounted, `["Router"]`. | unset |
| `slashBefore` | Which paths written without a slash get one between them and the prefix: `"everyPath"`, or `"wildcard"` for only the ones that start with `*`. | unset, which joins the two as written |

```ts
app.use("/api", ordersRouter);      // Express: { method: "use", ... }
app.route("/api", ordersApp);       // Hono:    { method: "route", ... }
```

The adapter composes the prefix into the path of every route on the mounted value. It follows the value through an import to whichever file declares it, and a mount nested deeper composes too.

A router mounted at two paths gives each of its routes twice, once for each path. When a mount's prefix doesn't read, the routes under it keep the path they're written with, at low confidence, and the summary says why.

Some mount methods also register middleware, as Express's `app.use(cors(), router)` does. When the pack's `wraps` has the same method and takes a function where the path goes, suss reads middleware there as a mount with no path. If it can't find the types of the package the value comes from, it still does so, and the routes get low confidence.

`servesOnlyMounted` lists the exports that serve requests only once they are mounted, such as Express's `Router`. When suss can't follow which router a mount is for, the routes on a listed router with no other mount get low confidence. They keep the path they're written with, since the mount may add a prefix or none. A path with no text besides its parameters, such as `/:id`, is left out.

A Hono app serves requests without a mount, so the Hono pack doesn't set this.

Set `slashBefore` to what the framework does with a path written without a slash. For a router mounted at `/files`:

| Path on the router | Express, `"wildcard"` | Hono, `"everyPath"` | Fastify, unset |
|---|---|---|---|
| `*` | `/files/*` | `/files/*` | `/files*`, which matches `/files2` too |
| `orders` | never matches | `/files/orders` | `/filesorders` |

#### `wraps`

```typescript
wraps?:
  | { method: string; targetPosition: number; runs?: "inOrder" | "whereverWritten"; ... }
  | { constructorOption: string; targetPosition: number; ... }
```

`wraps` describes how the framework registers a function that runs around a handler, such as middleware, an error handler or a validation hook. The registered function becomes a separate unit, and every unit registered on the same routable records a reference to it.

Three parameter positions, `continuationParam`, `throwParam` and `resultParam`, say how the framework invokes it.

| Field | What it does | Default |
|---|---|---|
| `method` | The method on the routable that registers the wrapper, `"use"` or `"onError"`. | required, unless `constructorOption` is set |
| `constructorOption` | The constructor option a wrapper is handed under, as `defaultHook` is in `new OpenAPIHono({ defaultHook })`. | required, unless `method` is set |
| `targetPosition` | Which argument is the wrapper, or for `constructorOption`, the options object. | required |
| `scopePosition` | Which argument is a path pattern that narrows the routes the wrapper runs for. | unset (every route) |
| `arity` | Matches only a function declared with exactly this many parameters. | unset |
| `continuationParam` | The parameter the wrapper calls to hand control on. | unset, for a wrapper that always responds |
| `throwParam` | The parameter that receives what the wrapped unit threw. A wrapper that declares one runs only on the throwing path. | unset |
| `ownResponseMethod` | The method of the error that gives the response the framework would send for it anyway, `getResponse` in Hono. A route keeps the status of the error where the handler returns its result. | unset |
| `resultParam` | The parameter that receives a value the framework worked out first, such as the outcome of validating a request. | unset |
| `variadic` | The method takes an optional path and then any number of functions, as `use(path?, ...fns)` does in Express and Hono. Each function is a wrapper, and a path written first narrows them. `pathCovers` is `"everythingBelow"` when `/orders` covers `/orders/{id}` too, as in Express, and `"whatItMatches"` when it doesn't, as in Hono. | unset |
| `runs` | `"inOrder"` when the framework runs wrappers and routes in the order they were registered, and `"whereverWritten"` when a wrapper covers every route on the routable. Set it on every wrapper with a `method`, because a wrong order gives routes the wrong statuses. See below. | `"whereverWritten"` |
| `events` | The call says which event the function runs on, as Fastify's `addHook("preHandler", fn)` does. `eventPosition` is the argument with the event, and `hooks` is the same list that `routeOptions` takes. The function runs for every route on the routable and on what it mounts, wherever the call is written. When suss can't read the event or the function, each of those routes gets a gap, and suss lists the call under `Not read`. | unset |

```ts
app.use(requireAuth);                       // { method: "use", targetPosition: 0, continuationParam: 2, runs: "inOrder" }
app.use((err, req, res, next) => { ... });  // continuationParam: 3, throwParam: 0, arity: 4, runs: "inOrder"
```

Express tells its error handlers apart from its middleware by `arity` alone, because both are registered with `app.use(fn)`. Express, Hono and Fastify use this, through `wrapperDiscovery`.

With `"inOrder"`, middleware runs for the routes registered after it, and an error handler for the routes registered before it. The same goes for a route on a mounted router, compared against the call that mounts it:

```ts
app.use(requireAuth);        // runs for /api/items
app.use("/api", router);     // router.get("/items", ...)
app.use(handleErrors);       // catches what /api/items throws
app.use(notFound);           // runs for no route above
```

Fastify's hooks and Hono's `onError` are `"whereverWritten"`. To find out which one a framework needs, run it with one route before the wrapper and one after it.

A pack written for 0.42.4 or older still works. suss reads `inStackOrder: true` as `runs: "inOrder"`, and `variadic: true` as `variadic: { pathCovers: "everythingBelow" }`.

When the wrapper and the route are registered in different functions, suss follows the calls that lead to each until two of them are in one function, and compares those. A route registered inside `registerRoutes(app)` comes where that call is. When no two calls meet, the wrapper still applies, and what it sends gets low confidence.

A router mounted at two places is one unit, so a wrapper only some of its mounts run gets low confidence on what it sends too.

#### `routeOptions`

```typescript
routeOptions?: {
  position: number;
  handler: readonly string[];
  method?: string;
  path?: readonly string[];
  hooks: readonly {
    option: string;
    continuationParam: number;
    terminals: TerminalPattern[];
    values?: readonly { parameter: number; methods: readonly string[] }[];
  }[];
}
```

`routeOptions` is for a registration call that takes an object of settings. The object can state the whole route, or only add to a route the call states:

```ts
app.route({ method: "GET", url: "/orders", preHandler: requireUser, handler });
// { position: 0, method: "method", path: ["url", "path"], handler: ["handler"], hooks: [...] }

app.get("/orders", { preHandler: requireUser }, handler);
// { position: 1, handler: ["handler"], hooks: [...] }
```

| Field | What it does | Default |
|---|---|---|
| `position` | Which argument is the object. | required |
| `handler` | The keys that lead to the handler, when it isn't the call's last argument. `["options", "handler"]` finds one inside another object. | required |
| `method` | The key for the method. A list of methods gives one route for each. | unset, when the call states the route |
| `path` | The keys the path can be under, in the order the library looks for them. | unset, when the call states the route |
| `hooks` | The options that take a function, or a list of them, to run around the handler. Write them in the order they run. `values` lists the parameters a plugin can add methods to, with the framework's own methods on each. When a hook calls any other method on one, or passes it to a package's function, the route gets a gap, because that call may end the request. | required, and can be empty |

Each hook becomes a separate unit, the way a wrapper does. `continuationParam` is the parameter it calls to hand control on, and `terminals` says what counts as a response in its body, in place of the pack's own list.

The object can be written in the call, kept in a variable, spread into another, or imported. When suss can't read part of it, the route is still listed with what suss did read, and the summary says which part is missing.

#### `libraryWrappers`

```typescript
libraryWrappers?: Array<{
  module: string;
  name: string;
  method?: string;
  versions: { library: string; versions: string };
  refuses: LibraryRefusal[];
  mayAlso?: { because: string; statuses?: number[] };
  turnedOffBy?: string[];
}>
```

`libraryWrappers` is a field of the pack, next to `discovery`. It lists the guards, pipes and middleware that come with a library, with the statuses they send. Their code isn't in the project, so suss can't read them. Hono's `basicAuth` sends a 401:

```ts
app.use("/admin/*", basicAuth({ username, password }));
```

```ts
libraryWrappers: [
  {
    module: "hono/basic-auth",
    name: "basicAuth",
    versions: { library: "hono", versions: ">=4.0.0 <5.0.0" },
    refuses: [
      {
        when: "the request has no valid credentials",
        status: 401,
        raises: ["hono.HTTPException", "globalThis.Error"],
        statusFields: ["status"],
      },
    ],
  },
],
```

Each route under `/admin/` gets a 401 outcome, with `when` as its condition. If the app has an error handler for a class in `raises`, the route gets what that handler sends instead.

| Field | What it does | Default |
|---|---|---|
| `module`, `name` | The module and the export, as the project imports them. `default` is what the module itself is, as in `cors()`. `*` is any export of the module. | required |
| `method` | The method that gives the wrapper, for one built in steps: `build` in `new ParseFilePipeBuilder().addValidator(...).build()`. `*` is any method. | unset |
| `versions` | The versions this was checked with. | required |
| `refuses` | Each way it turns a request away, in the order it checks them. An empty list is for one that never responds. | required |
| `mayAlso` | What else it may send, and why. See below. | unset, when the list is all it sends |
| `turnedOffBy` | The library's decorators that can turn it off for a route, `SkipThrottle` for NestJS's `ThrottlerGuard`. What it sends is low confidence on a route that has one. | unset |

An export whose statuses changed has an entry for each range of versions. When suss doesn't know which version the project runs, every entry applies. What they disagree on is low confidence, and the reason says which versions send which status.

##### One that isn't on the list

A route gets a gap for each guard or middleware that suss can't read and the pack doesn't list. Any redirect or failure is then in doubt on that route. A client that handles a 401 there gets a `deadConsumerBranch` at low confidence at most. So list the middleware that never responds too, such as `cors`, with an empty `refuses`.

##### What it may also send

Some middleware sends a status that nothing in the project's code points at. `express.json()` sends a 400 for a body it can't parse:

```ts
{
  module: "express",
  name: "json",
  versions: { library: "express", versions: ">=4.16.0 <6.0.0" },
  refuses: [],
  mayAlso: {
    because: "a body it can't parse gets a 400, and one that's too large a 413",
    statuses: [400, 413],
  },
}
```

The route doesn't get these as outcomes, so `check` doesn't ask a client to handle them. A client that does handle one is right to. When the library's source doesn't say which statuses they are, leave out `statuses`. The route then has a gap with the reason.

##### What a refusal says

| Field | What it does | Default |
|---|---|---|
| `when` | The request it turns away. Don't reword it later, because it's in the summary of every route behind the wrapper. | required |
| `status` | The status it sends. | required |
| `statusFrom` | The argument that sets another status, `{ at: 0, property: ["statusCode"] }`. | unset |
| `replacedBy` | Arguments that replace the whole response, such as a `handler` function. | unset |
| `onlyWith` | An argument it needs before it turns anything away. `is` gives the value that counts, and `isFunction` counts a function alone. | unset |
| `offWith` | An argument that turns it off, as `auto_error=False` does in FastAPI, or a list of them. | unset |
| `raises` | The class it throws, then the classes that one extends. By status, `{ 400: [...], 422: [...] }`, where the status picks the class. | unset, for one that writes the response itself |
| `statusFields` | The fields of the exception that have the status, for an error handler that sends `err.status`. | unset |

When suss can't read an argument that matters, as in `rateLimit(options)`, the listed status stays at low confidence and the reason gives the argument.

#### `registrationLoop`

```typescript
{
  type: "registrationLoop";
  elementShape: { methodKey: string; pathKey: string; handlerKey: string };
  receiver?: { importModule: string; importNames: string[] };
}
```

`registrationLoop` covers routes registered by looping over an array of route specs, which `registrationCall` can't see.

| Field | What it does | Default |
|---|---|---|
| `elementShape` | Which keys of each spec give the method, the path and the handler. | required |
| `receiver` | Ties the loop to a variable built from the same import the calls use. An unrelated loop in a file that happens to import the library is left alone. | unset (any loop over objects with those keys) |

```ts
for (const route of routes) {
  app[route.method](route.path, route.handler);
}
```

`httpRouteDiscovery` adds this for every HTTP pack. The array has to be written inline or in a `const` one hop away, and an array from another file isn't expanded.

#### `registrationTemplate`

```typescript
{
  type: "registrationTemplate";
  helperName: string;
  importModule?: string;
  subject?: { argument: number; importModule: string; importNames: string[] };
  registrations: Array<{ method: string; pathTemplate: string; handlerArg: string }>;
}
```

`registrationTemplate` expands one call to a project's own helper into the several routes it registers.

| Field | What it does | Default |
|---|---|---|
| `helperName` | The helper's name. | required |
| `importModule` | Narrows matches to a helper imported from this module, for when two packages export the same name. | unset |
| `subject` | Which argument is the routable. A route the helper registers then belongs to the same app as a route written beside the call, and that app's middleware applies to it. | unset |
| `registrations` | One entry per route the helper registers: its `method`, `pathTemplate` and `handlerArg`. | required |

```ts
registerCrud(app, "users", userHandlers);
```

`{N}` in `pathTemplate` and `handlerArg` substitutes the call's Nth argument, and `{N}.prop` reads a property off it. An argument that isn't a string literal goes in as its source text, marked opaque.

Packs don't write these by hand. `routeHelperIndex` reads the helper's body before extraction and emits one template per route it finds. Express, Fastify and Hono cover a project's own route helpers this way.

#### `fileConvention`

```typescript
{
  type: "fileConvention";
  filePattern: string;
  exportNames: string[];
  unit?: { terminals?: TerminalPattern[]; inputMapping?: InputMappingPattern };
  runsInFrontOf?: {
    files: string[];
    directories: string[];
    matcher: { export: string; property: string };
    requestPath: string[];
    versions: { library: string; versions: string };
  };
}
```

`fileConvention` picks out units by where the file is and what it exports.

| Field | What it does | Default |
|---|---|---|
| `filePattern` | A glob the file's path has to match. | required |
| `exportNames` | The exports that are units. | required |
| `unit` | The terminals and input mapping each unit is read with, when the pack's own don't fit. A closure that a project factory wraps around the export is read with them too. | unset, which uses the pack's own |
| `runsInFrontOf` | Says that the exported function runs in front of the routes beside its file. See [below](#runsinfrontof). | unset |

```ts
{ type: "fileConvention", filePattern: "**/pages/api/**/*", exportNames: ["default"] }
```

Next.js uses it for its two kinds of route: `**/app/**/route.{ts,tsx,js,jsx,mts,mjs}` exporting `GET`, `POST` and the rest, and `**/pages/api/**/*` exporting `default`. An app-router handler returns a `Response`, and a pages handler writes to the response object it gets as its second parameter. The app-router pattern gives its units their own terminals through `unit`, and suss doesn't take the route context an app-router handler gets second for a response.

##### `runsInFrontOf`

Some frameworks run one function in front of every route, from a file of its own that nothing imports. In Next.js it's `proxy.ts`:

```ts
export const config = { matcher: "/api/orders/:path*" };

export function proxy(request: NextRequest) {
  if (!request.headers.get("authorization")) {
    return Response.json({ message: "sign in first" }, { status: 401 });
  }
}
```

With `runsInFrontOf`, suss adds that 401 to every route the matcher covers. Give the units a `delegate` terminal for each way the function hands a request on, so suss doesn't take those for responses.

| Field | What it does |
|---|---|
| `files` | The file names, in the order the framework looks for them. |
| `directories` | The folders the routes are in, such as `app` and `pages`. The file counts only beside one of them. |
| `matcher` | The export and the property where the file writes the paths it runs for, as path-to-regexp patterns. A file without one runs for every route. |
| `requestPath` | What the function reads the request's path from, as properties of its first parameter. A response sent after a test of one of them has low confidence on every route. |
| `versions` | The versions of the framework that run such a file. suss doesn't compare them with the version a project uses. |

A route the matcher covers only in part gets the responses at low confidence. When suss can't follow the export to a function, each route gets a gap.

#### `decoratedRoute`

```typescript
{
  type: "decoratedRoute";
  importModule: string | string[];
  classDecorators: string[];
  methodDecoratorRouteMap: Record<string, string>;
  defaultStatusCodes?: Record<string, number>;
  statusCodeDecorator?: string;
  statusCodeConstants?: Record<string, number>;
  redirect?: {
    decorator: string;
    statusPosition: number;
    defaultStatus: number;
    statusKey: string;
  };
  globalPrefix?: {
    method: string;
    application: { importModule: string; importName: string; factory: string };
    exclude?: { option: string; pathKey: string; methodKey: string; methods: Record<number, string> };
  };
  versioning?: RouteVersioning;
  declaredStatuses?: {
    importModule: string | string[];
    decorators: Record<string, number | null>;
    statusKey: string;
  };
  wrappers?: RouteWrapperForms;
}
```

`decoratedRoute` matches route handlers written as decorated methods on a decorated class. The path comes from both decorators together.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The modules a method decorator has to be imported from. | required |
| `classDecorators` | The class decorators that mark a controller, matched by name. | required |
| `methodDecoratorRouteMap` | Each method decorator and the HTTP method it registers, with `"*"` for a catch-all such as `@All`. | required |
| `defaultStatusCodes` | The status a handler sends when it returns without stating one, by method decorator. | unset |
| `statusCodeDecorator` | A method decorator whose first argument sets the status. | unset |
| `statusCodeConstants` | The number each of the library's status constants equals, such as `HttpStatus.NO_CONTENT`, for when the library isn't installed. | unset |
| `redirect` | A method decorator that makes the route redirect, which of its arguments is the status, and the status without one. A returned object with `statusKey` in it sends that status instead. | unset |
| `globalPrefix` | The call that puts one path in front of every route. | unset |
| `versioning` | How a route states an API version and how the application serves one, NestJS's `@Controller({ version })` with `app.enableVersioning()`. | unset |
| `declaredStatuses` | Decorators on a route or its class that list a status it can respond with, such as `@ApiNotFoundResponse()`. A check doesn't expect a path to produce these. | unset |
| `wrappers` | What the framework runs around a route besides its handler, NestJS's guards, pipes, exception filters and middleware. A guard adds the statuses it sends to the route, and so does one that `libraryWrappers` lists. Any other leaves a gap that says which one it is. | unset |

```ts
@Controller("users")
class UsersController {
  @Get(":id")
  find(@Param("id") id: string) { ... }
}
```

The pair above gives `/users/:id`, and a constant passed by name resolves to the string it was written with.

A project's own decorator matches when it calls a listed one, and the path is the one it passes. With `Api = (path) => Controller("api/" + path)`, a class under `@Api("users")` is at `/api/users`. When a wrapper gives a path that doesn't come to one string, the route goes out without a path and doesn't pair.

NestJS REST declares it with `{ Get: "GET", Post: "POST", ... }`. NestJS microservices declares it for `@EventPattern` and `@MessagePattern`.

Three optional fields cover how the framework sets a status and a path that the handler doesn't write itself:

```ts
const app = await NestFactory.create(AppModule);
app.setGlobalPrefix("v2", { exclude: ["health"] });

@Post()
@HttpCode(202)
create(@Body() order: CreateOrder) { ... }
```

- `defaultStatusCodes` is for the verbs where the status differs from the terminal's `defaultStatusCode`. NestJS REST declares `{ Post: 201 }`.
- `statusCodeDecorator` is the decorator that sets a status, here `@HttpCode` imported from `importModule`. The `create` above responds `202`. The decorator wins over `defaultStatusCodes`. When its argument doesn't come to one number, the route's status is unread. A project's own decorator that calls it counts too, and so does one that calls `redirect`'s.
- `globalPrefix` describes the call that serves the routes above under `/v2`. `application` says how the application object is made, here `NestFactory.create` with `NestFactory` imported from `@nestjs/core`, and a call on any other object isn't read.
- `exclude` says where the call's second argument lists routes the prefix leaves out: under `option`, as a path or as an object with the path under `pathKey` and the method under `methodKey`. `methods` maps each member of the library's method enum, by its number, to a verb, with `*` for every verb.

The file has to import at least one of the method decorators from `importModule`, or the pattern doesn't discover any units in it. The prefix applies only when every such call in the run agrees on it.

#### `wrappers` on a `decoratedRoute`

`wrappers` lists each kind in the order the framework runs them, with every way to list one:

```ts
{
  what: "guard",
  runs: "before",
  decorator: "UseGuards",
  applicationMethod: "useGlobalGuards",
  token: "APP_GUARD",
  method: {
    name: "canActivate",
    returnDecides: { refusal: { status: 403 }, valueGivenBy: [{ module: "rxjs", name: "of" }] },
    responseFrom: "getResponse",
    routeFrom: ["getHandler", "getClass"],
  },
}
```

- `runs` is `before` for one that may respond and stop the request, `around` for one that may also change what the handler sends, and `onThrow` for an error handler.
- `method` is the method the framework calls on one. suss summarizes that method where the project wrote it, and adds what it sends to the route.
- `onParameters` is for one that runs on the handler's parameters. It says which parameter decorators give it a value, and `roles` says which part of the request each one reads, such as `{ Param: "pathParams" }`.
- `middleware` gives the methods of a chain such as `consumer.apply(log).exclude("health").forRoutes(CatsController)`. Its `onApplication` is for `app.use(path?, ...middleware)`, where the path is the whole path of a request.
- `onParameters.checksClass` is for one that checks a value against the rules on a class, NestJS's `ValidationPipe`. It says which packages' decorators are rules, so the route of a class without any rule doesn't get the status.

The ones that come with a library go in the pack's [`libraryWrappers`](#librarywrappers), with the statuses they send. One of a kind without a `method` leaves a gap on the route.

##### What `method` says

| Field | What it does | Default |
|---|---|---|
| `name` | The method the framework calls. | required |
| `returnDecides` | The request goes on only when the method returns a value that counts as true, or a promise of one. `refusal` is what the framework sends for any other. `valueGivenBy` lists library functions that pass their last argument on as the value. | unset, when its returned value doesn't matter |
| `responseFrom` | The method that gives it the response object. suss doesn't read what is sent through that, so the route keeps a gap. | required |
| `routeFrom` | The methods that give it the route it runs for. It may let a route through because of the route's decorators, so what it sends is low confidence. | required |

It also takes the parameter positions of [`wraps`](#wraps).

#### `routeTable`

```typescript
{
  type: "routeTable";
  table: RouteTableDeclaration;
  through?: "element";
  unread: Record<RouteUnread, string>;
}
```

`routeTable` reads the routes a table in one file declares, such as the JSX elements a client-side router is written with.

| Field | What it does | Default |
|---|---|---|
| `table` | Which elements or objects are routes, which of their attributes or keys give the path, the handler and the index flag, and where the nested routes are. | required |
| `through` | `"element"` reads each handler as a JSX element and takes the component its tag renders. | unset, which takes the handler itself |
| `unread` | The sentence a unit says when its route's path can't be read, one for each reason. | required |

```tsx
<Routes>
  <Route path="/orders" element={<Orders />}>
    <Route path=":id" element={<OrderDetail />} />
  </Route>
</Routes>
```

`@suss/recognize` composes the paths. A child path joins its parent's, and an index route takes its parent's. Each route becomes one unit on the function its handler settles to.

React Router declares its routes this way, as `REACT_ROUTER_ROUTES`, and every adapter reads the match through the module ops. A route whose path can't be read is left without a path, and its unit says why in the sentence `unread` gives for that reason.

The same `RouteTableDeclaration` describes routes that are written across files. The FastAPI and flask-restx packs give one to their decorated route patterns under `routes`. A router's prefix and every mount above it compose over the whole run.

A table that sets `deploymentBase: true` reads a value the deployment sets at the front of a path, such as the `process.env.ROOT` in `app.group(process.env.ROOT)`, as the base every route under it is served from. Without the flag, a route under that base is left without a path.

With it, the route's path opens with that value as a hole, `{ROOT}/orders`. Pairing reads an opening hole as the origin, the way it reads a client's `${API_URL}/orders`. The route pairs as `/orders` would.

The Rails pack declares its routes grammar as one, `RAILS_ROUTES`, and reads `config/routes.rb` with it through `composeRoutes` from `@suss/recognize`. Each Rails route goes on the controller action it points at, which the pack's own `controllerActions` pattern finds. The table doesn't build any units itself.

### Exports, classes and callbacks

#### `namedExport`

```typescript
{
  type: "namedExport";
  names?: string[];
  pattern?: string;          // "^[A-Z]"
  skipFiles?: string[];      // ["**/*.stories.*"]
  bodyEndsIn?: "element";
  members?: { named: Record<string, UnitSpec> };
}
```

`namedExport` finds units by their exported name.

| Field | What it does | Default |
|---|---|---|
| `names` | The export names to take, `["loader", "action"]` for React Router. | unset |
| `pattern` | A regular expression the export's name has to match. | unset |
| `skipFiles` | Globs for files whose exports aren't units, such as story and test files. | unset |
| `bodyEndsIn` | `"element"` keeps only a function one of whose returned values is a JSX element. | unset |
| `members` | Takes the listed members of the exported object instead of the export itself, each as the unit its `UnitSpec` says. | unset |

```ts
export async function loader({ params }) { ... }
```

React Router uses it for `loader`, `action` and `default`. The React pack uses it for `default`, and again with `pattern: "^[A-Z]"`, its story and test files in `skipFiles`, and `bodyEndsIn: "element"` for every other component a module exports. `names: ["default"]` with `fetch` and `queue` listed under `members` finds a Cloudflare Worker's handlers.

With only `names`, the TypeScript adapter reads it with its own handler. Any other field makes it a declared pattern, which every adapter reads the same way through the module ops.

A `UnitSpec` can say which of the unit's parameters the platform fills when it calls the unit, with `handedIn: [{ at: 1, name: "env" }]`. The adapter records that on the parameter when it claims the unit. A read chain off `handedIn("env")` reads `env.GREETING` in the body, whatever the parameter is called.

#### `manifest`

```typescript
{
  type: "manifest";
  entries: (filePath: string) => ManifestEntry[];
  functions?: (files: readonly string[]) => ManifestFunction[];
}
```

`manifest` finds the functions a deploy manifest beside the project says the platform calls in a file. The pack reads the manifest and returns one entry per function.

`functions` lists everything the manifests over the project deploy in the pack's language, whether or not the code has it. A run reports each one it doesn't have a summary for, with the manifest's line.

| `ManifestEntry` field | What it does | Default |
|---|---|---|
| `path` | The path of names to the function: `["handler"]`, or `["Reports", "Nightly"]` for a Ruby class in a module. | required |
| `member` | A method of the value at `path`, such as `{ name: "run", singleton: true }` for a Ruby class method. | unset |
| `units` | The units to build on the function. One function can be several deployed units. | required |

```ts
// Ruby's Reports::Nightly.run, deployed as one function
{ path: ["Reports", "Nightly"], member: { name: "run", singleton: true }, units: [/* one UnitSpec per deployed unit */] }
```

A name bound to a function is followed to the function. The AWS Lambda packs use it.

#### `subclassOf`

```typescript
{
  type: "subclassOf";
  inherits: { from: string[]; named: string[] }[];
  members: { kind: "instance" | "singleton"; names?: string[]; pattern?: string };
  calls?: Record<string, NamingCall>;
  className?: { call?: string; suffixRemoved?: string };
  skipClasses?: string[];
}
```

`subclassOf` takes the methods of an exported class whose ancestry reaches any one of the bases `inherits` lists, through any of the project's own classes in between. Each unit is named `Class.method`.

| Field | What it does | Default |
|---|---|---|
| `inherits` | The bases. A class reaches one when it extends one of `named` as one of the modules in `from` exports it. | required |
| `members` | Which methods are units: `kind` picks instance or class methods, and `names` or `pattern` narrows them. | required, and without `names` or `pattern` every method of that kind is a unit |
| `calls` | Makes a unit of each class-body call it lists, for a library whose classes declare their members by calling a method. | unset |
| `className` | The class's part of a unit's name: what a `call` in the body writes, or the class's own name with `suffixRemoved` taken off. | unset, which uses the class's own name |
| `skipClasses` | Classes that are bases and not units, such as `Types::BaseObject`. | unset |

Ruby has no imports. There `from` lists the library's constant: `ViewComponent` for `ViewComponent::Preview`. `rubyConstants("ViewComponent::Preview")` from `@suss/recognize` builds that entry from the constant as a project writes it.

A Ruby class written inside a module, as `module Billing; class Nightly < Workers::WorkerEntrypoint` writes one, is read too. Its units are named under its full name, `Billing::Nightly.fetch`.

`calls` reads a library whose classes declare their members by calling a method:

```ruby
class CampaignType < Types::BaseObject
  field :launch_date, String
end
```

```typescript
{
  type: "subclassOf",
  inherits: rubyConstants("Types::BaseObject"),
  skipClasses: ["Types::BaseObject"],
  members: { kind: "instance", names: [] },
  className: { call: "graphql_name", suffixRemoved: "Type" },
  calls: {
    field: {
      name: { at: 0 },
      naming: { camel: { keyword: "camelize", default: true } },
      runs: [
        { classAt: { keyword: "mutation" }, method: "resolve" },
        { method: { keyword: "resolver_method" } },
        { method: "named" },
      ],
    },
  },
}
```

That declaration gives the class above one unit, `Campaign.launchDate`. Its name comes from two parts:

- `className` gives the class's part: the string a `graphql_name` call in the body writes, or else the class's own name with `suffixRemoved` taken off. `CampaignType` becomes `Campaign`.
- `name` gives the unit's part from the call's first argument, and `naming` turns it to camel case unless the call writes `camelize: false`.

`runs` says which method the unit runs, and the first pick whose keyword the call writes wins. `mutation: Mutations::Launch` runs that class's `resolve`, `resolver_method: :count_all` runs the class's `count_all`, and otherwise the unit runs the class's method under the argument's own name.

`members` with an empty `names` list keeps every plain method from becoming a unit, and `skipClasses` keeps the base itself from being read as a type. The graphql-ruby pack declares its fields this way.

A TypeScript or Python class the file doesn't export isn't read. A project class between the class and the base counts only when the run reads the file that declares it.

#### `marked`

```typescript
{
  type: "marked";
  word: string;                                   // "use server"
  scopes: ("module" | "function")[];
  name: ("assignedName" | "countInFile")[];
  countedAs: string;                              // "serverAction"
  unit?: { terminals?: TerminalPattern[]; inputMapping?: InputMappingPattern };
}
```

`marked` reads a directive prologue. At module scope it makes every exported function a unit, under the name it is exported as, and at function scope it makes each function whose body opens with the directive one.

| Field | What it does | Default |
|---|---|---|
| `word` | The directive, `"use server"`. | required |
| `scopes` | Where the directive counts: at the top of the module, at the top of a function, or both. | required |
| `name` | How a function is named, the first rule that gives a name winning: the variable or property it is assigned to (`"assignedName"`), or a count in the file (`"countInFile"`). | required |
| `countedAs` | The name a counted function takes, as `countedAs#0`, `countedAs#1` and so on in the file. | required |
| `unit` | The terminals and input mapping each unit is read with, when the pack's own don't fit. | unset, which uses the pack's own |

```ts
"use server";

export async function cancelOrder(id: string) { ... }
```

Every unit is bound as a call of its module under the unit's name, since the framework exposes a marked function by that name, inline ones included. `unit` exists because a server action returns a value where the pack's route handlers send a response. The Next.js pack uses it for server actions.

Only TypeScript writes a directive. In Python and Ruby the pattern doesn't find any units.

#### `registeredFunction`

```typescript
{
  type: "registeredFunction";
  start: ReceiverOrigin;                        // imported({ from: ["react-dom/client"], ... })
  method?: string;                              // "render"
  handler: { at: number; through?: "element" };
  nameAt?: { at: number; named: Record<string, UnitSpec> };
  in?: "moduleBody" | "file";                   // "file"
}
```

`registeredFunction` finds a function that a call in the module body hands to a library, when that call is the function's only mention.

| Field | What it does | Default |
|---|---|---|
| `start` | What makes the call: the callee itself, or with `method`, the receiver the method is called on. | required |
| `method` | The method called on a receiver the start accepts. | unset (the callee itself is the start) |
| `handler` | The argument that is the function. `through: "element"` follows a JSX element to the component its tag renders. | required |
| `nameAt` | The argument that gives the unit's name, as a literal or a name kept in a const. It keeps only the names it lists. | unset |
| `in` | Which calls are read: the module body's, or with `"file"`, every call in the file. | `"moduleBody"` |

```ts
addEventListener("fetch", handle);
createRoot(el).render(<App />);   // through: "element"
```

When the start is a global and there is no `method`, as with `global("addEventListener")`, the call has to be written with the global's name. A file whose text never writes it is skipped before its calls are read.

When every member of the start is an import or a construction from a module, the file's text has to write one of the modules. The React pack's boot patterns, for example, read only files that write `react-dom`.

#### `decorated`

```typescript
{
  type: "decorated";
  on: ReceiverOrigin;                           // constructedFrom({ from: ["fastapi"], named: ["FastAPI"] })
  named: Record<string, DecoratedUnitSpec>;     // { middleware: { kind: "middleware" } }
}
```

`decorated` finds a function written under a decorator that a library offers as a method of an object it made.

| Field | What it does | Default |
|---|---|---|
| `on` | What made the object the decorator is a method of. It's asked of the call the decorator's receiver was written as, `FastAPI()` for `app`. | required |
| `named` | The decorator methods, each with the unit the function under it becomes. | required |

```python
app = FastAPI()

@app.middleware("http")
async def add_timing(request, call_next): ...
```

The unit takes the function's own name, and a function written inside another function or a class counts. A decorator written without a call, `@app.before_request`, is read through the object it is read off.

Every adapter reads the pattern through the module ops, though only TypeScript and Python have decorators. The FastAPI and flask-restx packs declare their middleware and request hooks as `decoratedWrapper` forms, and the Python adapter reads each one through this pattern.

An object a project function returns doesn't count, since `on` is asked of the construction. A class under the decorator doesn't become a unit.

#### `callbackArgument`

```typescript
{
  type: "callbackArgument";
  importModule: string;      // "bullmq"
  importName: string;        // "Worker"
  callbackPosition: number;  // 1
}
```

`callbackArgument` finds a function handed to a call or construction of a library export, which the library then calls with the work it delivers.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The module the library export comes from. | required |
| `importName` | The export the function is handed to. | required |
| `callbackPosition` | Which argument is the function. | required |

```ts
import { Worker } from "bullmq";
import { sendEmail } from "./processors";

new Worker("emails", sendEmail);
```

`new Worker(...)` and `worker(...)` both match, and only when the callee comes from `importModule`. A project class with the same name is left alone. The function is followed the way any value is. `sendEmail` above is the function in `./processors`.

Pair it with a declared `binding` whose channel is `callArgument` to read the boundary off the same call. The BullMQ pack uses it.

A function that doesn't settle to one body, such as a parameter or a file path the library loads itself, doesn't become a unit.

#### `entryObject`

```typescript
{ type: "entryObject"; entry: string; target: string; inputs: string }
// { type: "entryObject", entry: "default", target: "component", inputs: "args" }
```

`entryObject` reads a module whose entry export says which unit the module is about, and whose other exports each give that unit one set of inputs.

| Field | What it does | Default |
|---|---|---|
| `entry` | The entry's export name. | required |
| `target` | The entry's property that says which unit. A module whose entry lacks it is skipped. | required |
| `inputs` | The property the entry and each member write inputs under. | required |

```ts
export default { component: Button, args: { size: "md" } };
export const Primary = { args: { variant: "primary" } };
```

In a Storybook file the default export says the component, and each named export that comes to an object is a story with its args. Each member's inputs are the entry's, then its own. A story's arg replaces the meta's under the same key.

A member has no function. This match never builds a unit, and a pack can't list it in `discovery`. A contract reader calls `discoverEntryObject` from `@suss/recognize` over a file's module ops instead, and it reads the same way in TypeScript, Python and Ruby.

### GraphQL resolvers and operations

#### `decoratedMethod`

```typescript
{
  type: "decoratedMethod";
  importModule: string | string[];
  classDecorators: string[];
  methodDecorators: string[];
  methodDecoratorTypeMap: Record<string, string>;
  typeDecorators?: string[];
}
```

`decoratedMethod` finds GraphQL resolvers written as decorated methods, the way NestJS declares them. It selects units the same way `decoratedRoute` does, then reads a resolver from each one.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The modules a method decorator has to be imported from. | required |
| `classDecorators` | The class decorators to match. The first one found on a class supplies the type when the map doesn't. | required |
| `methodDecorators` | The method decorators that mark a resolver, such as `["Query", "Mutation", "ResolveField", "Subscription"]`. | required |
| `methodDecoratorTypeMap` | The decorators that set their own type, and the type each one sets. | required |
| `typeDecorators` | The decorators that make a class a type of the schema, such as `@ObjectType("Recipe")`. A string as the first argument is the type's name. | unset, and the type is the class's name |

```ts
@Resolver(() => User)
class UserResolver {
  @Query(() => User)
  user(@Args("id") id: string) { ... }

  @ResolveField()
  posts(@Parent() user: User) { ... }
}
```

`@Query` puts its field on the root `Query` type however the class is decorated. It goes in the map. `@ResolveField` needs the class to say which type. It stays out of the map, and `@Resolver(() => User)` on the class supplies the type. The field name is the method's name unless the decorator overrides it, as `@Query("foo")` and `@Query(() => User, { name: "foo" })` both do.

When neither the map nor the class decorator gives a type, or the decorator's name doesn't come to one string, the binding goes out without that part and doesn't pair. Python decorators go through `decoratedFunctionRoute` and `decoratedClassRoute`, which the Python adapter defines for itself. See [Read Python or Ruby](/guides/python-and-ruby).

#### `resolverMap`

```typescript
{
  type: "resolverMap";
  importModule: string;
  importName: string;
  mapProperty: string;
  excludeTypes?: string[];
}
```

A code-first GraphQL server passes a configuration object with a two-level resolver map on it to a constructor or factory. `resolverMap` matches that call.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The module the server comes from. | required |
| `importName` | The constructor or factory. | required |
| `mapProperty` | The configuration property the map is under. The key belongs to the library. The adapter doesn't assume one. | required |
| `excludeTypes` | Types whose fields aren't discovered, such as `Subscription`. | unset, which reads every type |

```ts
new ApolloServer({
  typeDefs,
  resolvers: {
    Query: { users: async () => { ... } },
    User: { fullName: (parent) => `${parent.first} ${parent.last}` },
  },
});
```

Each inner function becomes one unit with `graphql-resolver(typeName, fieldName)` semantics. Both `new Ctor(cfg)` and `ctor(cfg)` match, since Apollo's standalone server uses `new` and yoga uses a bare call. The Apollo pack declares `mapProperty: "resolvers"`.

The map can be spread together, imported, or returned by a function in the project. A field of `Query`, `Mutation` or `Subscription` whose function suss couldn't find becomes a unit without a body. For a part it couldn't read at all, such as a map a library merges, the unit has no field name, and `suss check` doesn't report a field as unknown because of it.

#### `graphqlHookCall`

```typescript
{
  type: "graphqlHookCall";
  importModule: string;
  hooks: Array<{ hookName: string; operationType: "query" | "mutation" | "subscription" }>;
  clientOption?: { argument: number; property: string };
}
```

Apollo Client and urql are normally used through hooks, and `graphqlHookCall` matches one of those hook calls on the consumer side. Each call becomes a `client`-kind unit with `graphql-operation` semantics.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The module the hooks come from. | required |
| `hooks` | Each hook and the operation type it performs, which is used when the document's header can't be read. | required |
| `clientOption` | Where a call passes its own client instead of the app's: the options argument and the option. | unset |

```ts
const GET_USER = gql`query GetUser($id: ID!) { user(id: $id) { id } }`;
const { data } = useQuery(GET_USER, { variables: { id } });
```

The document can be an inline `gql` template, a const in this module or an imported one, a `.graphql` file import, or a generated `TypedDocumentNode`. When the body can't be read, the operation header falls back to the `TypedDocumentNode` type arguments, and the per-hook `operationType` supplies the type.

A document that still can't be resolved is kept on the summary as `metadata.graphql.unresolvedDocument`. The Apollo client pack uses it.

#### `graphqlImperativeCall`

```typescript
{
  type: "graphqlImperativeCall";
  importModule: string;
  importName: string;
  methods: Array<{
    methodName: string;
    documentKey: string;
    operationType: "query" | "mutation" | "subscription";
  }>;
}
```

`graphqlImperativeCall` covers the imperative form, where the document is passed on a configuration property.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The module the client comes from. | required |
| `importName` | The client's constructor, such as `ApolloClient`. | required |
| `methods` | Each method, the configuration property the document is on, and the operation type to use when the document's header is anonymous. | required |

```ts
const client = new ApolloClient({ uri });
await client.query({ query: GET_USER, variables: { id } });
```

When the document's header is anonymous, the method's `operationType` sets the operation type. A named header takes precedence. The Apollo client pack uses it.

Discovery fires only when the named constructor is imported, since otherwise any object with a `query` method would look like a match.

### Contract clients

#### `clientCall`

```typescript
{
  type: "clientCall";
  importModule: string;   // "@ts-rest/core"
  importName: string;     // "initClient"
}
```

`clientCall` finds the calls on a client built from a contract, the consumer side of a contract-first library.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The module the client's builder comes from. | required |
| `importName` | The builder. A call on the export itself counts too. | required |

```ts
const client = initClient(contract, { baseUrl: "" });
await client.getUser({ params: { id } });
```

The adapter finds what `importName` from `importModule` built, wherever the project keeps it, and every method called on it makes the enclosing function a `client`-kind unit.

With `bindingExtraction: { method: { type: "fromClientMethod" }, path: { type: "fromClientMethod" } }`, the method and path are the ones the contract lists for the method being called. The pack's `contractReading` says how to find the contract. ts-rest uses it.

A library whose calls state their own method and URL, such as fetch, axios, requests, httpx, aiohttp, Faraday and Net::HTTP, declares its requests with `@suss/recognize`'s `httpRequests` instead, as [Client requests](/packs/patterns/calls-and-hooks#client-requests) shows.

### Package exports

#### `packageExports`

```typescript
{
  type: "packageExports";
  packageJsonPath?: string;   // absolute; omit when `workspaces` is set
  workspaces?: true;
  subPaths?: string[];
  excludeNames?: string[];
}
```

`packageExports` treats a package's public exports as a boundary. The adapter reads the manifest, resolves every reachable entry point (the root `.` plus any sub-path in `exports`), and follows barrel re-exports. It emits one `library`-kind unit per exported function, the provider side of an in-process `function-call` boundary.

| Field | What it does | Default |
|---|---|---|
| `packageJsonPath` | The absolute path of the package's `package.json`. | required unless `workspaces` is set |
| `workspaces` | `true` applies the pattern once per package the workspace manifest declares, since the package list is a property of the project itself. | unset |
| `subPaths` | The `exports` keys to read, without the leading `./`, with the root as `"."`. | unset, which reads every sub-path that resolves |
| `excludeNames` | Export names to skip, usually `["default"]`. | unset |

```ts
export const listOrders = withLogging(async (id) => { ... });
```

An export written like that is a unit too, when `withLogging` is a project function that hands back something which runs the function it was given. The unit goes by the export's name and reads that function.

Each binding is identified by `{ package, exportPath }`. A sub-path export comes out as `@suss/behavioral-ir/schemas::BehavioralSummarySchema`. Root exports leave the sub-path segment out. The package-exports pack uses it.

It resolves the `types`, `default` and `import` conditions on `exports`, and falls back to `types`, `main` and `module` when there is no `exports` field.

A wrapper whose body is outside the project, such as one from a library, leaves the export out, since the run can't tell whether what it builds is a function. Pattern exports (`./utils/*`) and `development`-conditional resolution aren't done yet, and come back as warnings on the resolver result.

The adapter writes a `moduleSurface` pattern of the same kind for each module the project lists in `suss.json`, with each binding keyed `fn:<module>::<exportName>`. Packs don't declare it.

#### `packageImport`

```typescript
{ type: "packageImport"; packages?: string[]; workspaces?: true }
```

`packageImport` finds the consumer side of that same boundary. The adapter scans for imports of the listed packages and records every call site, and each enclosing function becomes one `caller`-kind unit per imported binding it invokes.

| Field | What it does | Default |
|---|---|---|
| `packages` | The packages to track, as exact module specifiers with the sub-path included, such as `"@suss/behavioral-ir/schemas"`. | required unless `workspaces` is set |
| `workspaces` | `true` tracks imports of every package the workspace declares. One workspace package calling another is the consumer side. | unset |

```ts
import { parseSummaries } from "@suss/behavioral-ir";

export function load(json: unknown) {
  return parseSummaries(json);   // one caller unit, paired by fn:@suss/behavioral-ir::parseSummaries
}
```

Each binding is identified as `function-call { package, exportPath }`, the same as the `packageExports` providers. The checker pairs them by `fn:<package>::<exportPath>`. The package-exports pack uses it.

Several call sites inside one function to the same binding collapse to one unit, and call sites to different bindings produce one unit each. Named and default imports with bare-identifier calls are covered.

Namespace imports (`import * as X`) and member-call chains (`X.method()`) aren't done yet. When a file in the project re-exports the package and another file imports it from there, the unit binds to that file in between.

### Test cases

#### `testCases`

```typescript
{
  type: "testCases";
  files: { matching: string[]; listed?: string[] };
  functions?: { pattern: string };                         // pytest: "^test"
  classes?: {
    inherits?: { from: string[]; named: string[] }[];
    named?: string;                                        // pytest: "^Test"
    nested?: boolean;
    methods: { pattern: string };
  };
  calls?: {
    from: ReceiverOrigin;                                  // imported from vitest, or the RSpec global
    body: "block" | "function";
    groups: { names: string[]; skipped?: string[] };
    cases: { names: string[]; skipped?: string[] };
    globalsIn?: { matching: string[] };
    topLevelCases?: boolean;
    shared?: { names: string[]; includes: { method: string; nestedTitle?: string }[] };
    modifiers?: { skip: string[]; takingArguments: string[]; perRow: string[] };
  };
  before?: BeforeCase;
  skips?: {
    decorators?: { origins: ReceiverOrigin[]; variable?: string };
    statements?: string[];
    metadata?: string[];
  };
  runner?: { prefixes?: string[]; names?: string[]; chains?: boolean };
  mocks?: MockRule[];
}
```

`testCases` finds test cases the way a runner collects them, and `@suss/recognize` reads it through the module ops. The same member works in every language.

| Field | What it does | Default |
|---|---|---|
| `files` | Which files are read: a file whose name matches one of `matching`, and with `listed`, only when it also matches one of the listed paths on whole path segments from the end. | required |
| `functions` | Cases written as functions of the module. | unset |
| `classes` | Cases written as methods of a class. | unset |
| `calls` | Cases written as calls inside group calls. | unset |
| `before` | What the runner calls before a case. | unset |
| `skips` | What marks a case as not run. | unset |
| `runner` | The calls a case makes to the runner itself. | unset |
| `mocks` | How the runner replaces something. | unset |

```python
def test_cancel():              # functions: { pattern: "^test" }
    ...

class TestRefund:               # classes: { named: "^Test", methods: { pattern: "^test" } }
    def test_twice(self): ...
```

`suss extract --intent` fills `listed` in from the tests the PRDs list.

#### Case forms

A runner writes its cases in one of three ways, and a pack sets the form or forms its runner uses:

- `functions` takes a function the module declares at its top level whose name matches the pattern, as pytest collects `def test_cancel():`.
- `classes` takes a class that matches `named` or reaches one of the `inherits` bases, and each of its methods whose name matches `methods.pattern`. pytest collects `Test` classes and `unittest.TestCase` subclasses this way, and Minitest collects subclasses of `Minitest::Test` and the Rails test cases. With `nested`, a class written inside a collected class is read too, its name another title.
- `calls` takes cases written as calls inside group calls, the style of vitest, jest, mocha and RSpec.

A case written as a call is named by the titles of the groups it is written inside and its own, joined with ` > `. A case written in a callback or a loop inside a group is in that group. The `calls` fields:

| `calls` field | What it does |
|---|---|
| `from` | Where the runner's functions come from: an import, as `vitest` exports `describe` and `it`, or a global whose methods they are, as `RSpec.describe`. |
| `body` | Whether a case runs the block its call is written with, as in Ruby, or the first function passed after its title. |
| `groups`, `cases` | The functions that open a group and a case, and under `skipped` the ones the runner skips, such as `xdescribe`. |
| `globalsIn` | Files where a runner function the file neither imports nor declares counts too. |
| `topLevelCases` | Whether a case written outside every group counts. A top-level case doesn't count in RSpec. There `it` is a method of the group it's written in. Left out, it does. |
| `shared` | RSpec's `shared_examples` and the calls that include them, each includer getting its own cases. |
| `modifiers` | `it.skip`, `it.skipIf(condition)(...)`, and a per-row modifier such as `it.each`, which declares the case once under the title as written and records that title as unresolved. |

#### Setup, skips and runner calls

`before` lists what the runner calls before a case, and the case's unit calls each one. A path through a setup counts as the case reaching what the setup calls. It covers module functions such as pytest's `setup_function`, methods such as `setUp`, and calls written in a class or group body such as Minitest's `setup do` and RSpec's `before`.

`skips` says what marks a case as not run: a decorator such as `@pytest.mark.skip`, a `skip` statement in the body, or `skip: true` metadata on an RSpec example.

`runner` lists the calls a case makes to the runner itself, such as `assert_equal` or `expect(x).to eq(y)`. These don't call project code, and they are left off the case's effects.

#### Mocks

`mocks` says how the runner replaces something:

| Rule | What it reads | Example |
|---|---|---|
| `replacesModule` | the dotted path or specifier a call passes | `vi.mock("./orders")`, `patch("orders.service.cancel")` |
| `replacesMember` | the object and the member's name | `vi.spyOn(orders, "cancel")`, Minitest's `Order.stub(:cancel, 1)` |
| `replacesMessages` | an RSpec message expectation | `allow(Order).to receive(:cancel)` |
| `replacesConstant` | a constant replaced by its name | `stub_const` |
| `standsIn` | a stand-in the test builds | `instance_double` |

A mock applies to every case in the group or case it is written in, and to every case in the file when it is written outside them.

#### Pack placement

| Language | Where the pack lists the match |
|---|---|
| TypeScript | in `discovery`, as the vitest pack does |
| Python | as the `cases` of an entry under `tests`, beside pytest's fixture rules |
| Ruby | under `tests` for a runner written as calls, as RSpec is, with RSpec's `let` and `subject` rules beside it, and under `testClasses` for a runner written as classes, as Minitest is |

## `BindingExtraction`

`bindingExtraction` on a discovery pattern says where the HTTP method and path of the route it finds come from. A client declared with `httpRequests` says the same on its methods table. On the client side only ts-rest's `clientCall` uses this.

### Method

| Variant | What it reads |
|---|---|
| `{ type: "fromRegistration"; position: "methodName" \| number; nameMap? }` | The registration call. `"methodName"` means the method registered on is the HTTP method. `app.get` gives `GET`. A number reads it out of that argument instead. `nameMap` covers a registration recorded as something other than its own name uppercased, the way `.all` is recorded as `"*"`. |
| `{ type: "fromExportName" }` | The export name is the method, which is the Next.js App Router convention. |
| `{ type: "fromContract" }` | A separate contract definition, as ts-rest has. |
| `{ type: "fromClientMethod" }` | The client call's method name, resolved back through the contract. `client.getUser(...)` finds `GET`. |
| `{ type: "fromArgumentProperty"; position; property; default? }` | A property on an argument, falling back to `default` when the argument doesn't state it. The Hono pack reads `method` off the route object `createRoute` builds. |
| `{ type: "literal"; value }` | Fixed. A React Router loader is always `GET`. |

### Path

| Variant | What it reads |
|---|---|
| `{ type: "fromArgument"; position }` | The argument at that position. `app.get("/users", h)` gives `/users`. A name bound to a string is followed to what it was written as. `app.get(USERS, h)` gives `/users` too. |
| `{ type: "fromArgumentProperty"; position; property }` | A property on the argument, the way a route object built by Hono's `createRoute` stores its path. |
| `{ type: "fromFilename"; root; dropBasenames?; dynamic?; dropParenthesized?; flat? }` | Where the file is on disk. Next.js uses it. |
| `{ type: "fromContract" }` / `{ type: "fromClientMethod" }` | As for the method. |

A template is read hole by hole. `` `${BASE}/items/:id` `` with `BASE = "/api"` gives `/api/items/:id`. A hole suss can't follow becomes `{name}`, which the path normalizer treats the same way as `:name`.

`fromFilename` takes the framework's filename convention:

| Option | What it says |
|---|---|
| `root` | Where a route path starts. |
| `dropBasenames` | Filenames that only say what kind of file it is and don't add a path segment, such as `route` and `page`. |
| `dynamic` | How the framework writes a parameter: `"brackets"` for Next.js's `[id]`, `"dollarPrefix"` for `$id`. |
| `dropParenthesized` | Whether a directory in parentheses organizes files without appearing in the URL, as `app/(marketing)/about` does. |
| `flat` | Whether one filename contains the whole path with dots between the segments, as `routes/orders.$id.tsx` does. |

For example, `app/api/orders/[id]/route.ts` under `{ root: "app", dropBasenames: ["route"], dynamic: "brackets" }` gives `/api/orders/{id}`, which pairs with an Express provider writing `/api/orders/:id`.

### `binding`

`bindingExtraction` only describes REST bindings. A pattern whose boundary is a queue uses `binding` instead:

```typescript
binding: {
  semantics: "message-bus";
  messageBus: MessageBusTechnology;
  channel:
    | { from: "decoratorArgument"; position: number }
    | { from: "callArgument"; position: number }
    | { from: "literal"; value: string }
    | { from: "unstated" };
  wildcards?: {
    rules: Array<{
      separator: string;
      matches: Record<string, "word" | "rest" | "anything">;
      sharedPrefix?: string;
    }>;
    transportUnknown?: boolean;
  };
}
```

| `channel` | What it reads | Used by |
|---|---|---|
| `decoratorArgument` | the decorator that selected the handler. `@EventPattern("order.placed")` gives `order.placed` | NestJS microservices |
| `callArgument` | the call a `callbackArgument` match found the function in. `new Worker("emails", processor)` gives `emails` | BullMQ |
| `literal` | a channel the library fixes | |
| `unstated` | suss knows the message bus but not the channel, and the binding pairs the way any null channel pairs | |

A constant passed by name is followed to the string it was written as, and a channel that doesn't settle to one string is left null.

`wildcards` is for a broker whose handlers can subscribe to several channels at once, as `@MessagePattern("math.*")` does on NATS. For NATS the rule is `{ separator: ".", matches: { "*": "word", ">": "rest" } }`:

| In a rule | What it says |
|---|---|
| `separator` | What is between two words of a channel. With `""` each character is a word, as on Redis. |
| `matches` | What each wildcard takes: one `word`, the `rest` with at least one word in it, or `anything`, which is any number of words and can be none. |
| `sharedPrefix` | The word in front of a subscription that a group shares, MQTT's `$share`. |

When the pack can't tell which broker a project uses, it lists the rule of each one and sets `transportUnknown`. `suss check` then doesn't report a send that one of the rules matches, and doesn't count it as compared.
