---
title: Pack patterns
description: Every pattern type a pack can use, the code each one matches, and the shipped pack that uses it.
---

# Pack patterns

A pack is a `PatternPack` object, and each field on it takes one of the pattern types below. [How packs work](/packs/what-a-pack-is) explains how a run loads a pack, and [Write a pack](/packs/write-a-pack) builds a framework pack from start to finish. For a library your code calls (a database, HTTP client, queue or runtime helper), start with [Build a pack with `@suss/recognize`](/packs/recognize/).

## Every pattern type

`discovery` finds the units a framework defines. Each entry is a [`DiscoveryPattern`](#discoverymatch-variants) whose `match` is one of these:

| Type | What it reads |
|---|---|
| [`registrationCall`](#registrationcall) | a handler registered through a call chain that starts from an import, `app.get(path, handler)` |
| [`registrationLoop`](#registrationloop) | routes registered in a loop over an array of route specs |
| [`registrationTemplate`](#registrationtemplate) | a call to a project's own helper that registers several routes |
| [`fileConvention`](#fileconvention) | a unit picked out by where its file is and what it exports |
| [`decoratedRoute`](#decoratedroute) | a route handler written as a decorated method on a decorated class |
| [`routeTable`](#routetable) | the routes a table in one file declares, such as a client-side router's JSX |
| [`namedExport`](#namedexport) | a unit found by its exported name |
| [`manifest`](#manifest) | the functions a deploy manifest says the platform calls |
| [`subclassOf`](#subclassof) | the methods of a class that extends a library's base |
| [`marked`](#marked) | a function under a directive such as `"use server"` |
| [`registeredFunction`](#registeredfunction) | a function a call hands to a library, `createRoot(el).render(<App />)` |
| [`decorated`](#decorated) | a function under a decorator a library object offers, `@app.middleware("http")` |
| [`callbackArgument`](#callbackargument) | a function handed to a library call or construction, which the library runs later |
| [`entryObject`](#entryobject) | a module whose entry export says which unit it is about, such as a Storybook file |
| [`decoratedMethod`](#decoratedmethod) | a GraphQL resolver written as a decorated method |
| [`resolverMap`](#resolvermap) | the resolver map a code-first GraphQL server is configured with |
| [`graphqlHookCall`](#graphqlhookcall) | a GraphQL hook call on the consumer side, `useQuery(GET_USER)` |
| [`graphqlImperativeCall`](#graphqlimperativecall) | a GraphQL call that passes its document on an options property, `client.query({ query })` |
| [`clientCall`](#clientcall) | a call on a client built from a contract, as ts-rest builds one |
| [`packageExports`](#packageexports) | a package's public exports, the provider side of a function-call boundary |
| [`packageImport`](#packageimport) | the calls into those exports from another package |
| [`testCases`](#testcases) | test cases, the way a runner collects them |

A discovery pattern also says where a route's method and path come from, how a router is mounted, and what runs around a handler:

| Field | What it reads |
|---|---|
| [`bindingExtraction`](#bindingextraction) | the HTTP method and path of a route |
| [`binding`](#binding) | the channel of a queue boundary |
| [`mount`](#mount) | a router mounted under a prefix |
| [`wraps`](#wraps) | middleware, error handlers and validation hooks |

`terminals` describes what ends a path through a unit. Each entry is a [`TerminalPattern`](#terminalmatch-variants) whose `match` is one of these:

| Type | What it reads |
|---|---|
| [`returnShape`](#returnshape) | a return of an object literal that has the listed properties |
| [`returnStatement`](#returnstatement) | any return |
| [`parameterMethodCall`](#parametermethodcall) | a method call on a parameter, `res.status(201).json(order)` |
| [`throwExpression`](#throwexpression) | a `throw` |
| [`functionCall`](#functioncall) | a call to a named function, `json(user)` or `process.exit(1)` |
| [`jsxReturn`](#jsxreturn) | a return of a JSX element |
| [`functionFallthrough`](#functionfallthrough) | the end of a body that neither returns nor throws |
| [`parameterCall`](#parametercall) | a call to a parameter, `next()`, which the adapter builds from `wraps` |
| [`TerminalExtraction`](#terminalextraction) | the status code and body a terminal produces |

`inputMapping` says how a unit's arguments arrive:

| Type | What it reads |
|---|---|
| [`positionalParams`](#positionalparams) | fixed roles by parameter position |
| [`objectParam`](#objectparam) | one object parameter whose properties are the inputs |
| [`componentProps`](#componentprops) | component props, under whatever names the author wrote |
| [`decoratedParams`](#decoratedparams) | roles from parameter decorators |
| [`allPositional`](#allpositional) | every parameter, with its own name as its role |

The rest of the pack's fields:

| Field | What it reads |
|---|---|
| [`protocol`](#protocol) | the transport class the boundary crosses |
| [`servedBeside`](#servedbeside) | what a framework serves besides its routes |
| [`requestSpelling`](#requestspelling) | where a REST handler reads each part of the request |
| [Declared calls](#declared-calls) | the calls a library offers: queries, sends, requests and callbacks |
| [`responseSemantics`, `failureDelivery`](#responsesemantics-and-failuredelivery) | what a client's response members mean, and how it hands back a refusal |
| [`invocationRecognizers`, `accessRecognizers`](#recognizers) | a call or a property access that a builder doesn't describe |
| [`subUnits`](#sub-units) | units the runtime schedules from a parent's body |
| [`exitCodeWrites`](#process-exit) | where a program sets its exit code |
| [`argumentParsers`](#argumentparsers) | the flags a command-line parser declares |
| [`requiresImport`](#requiresimport) | which files the pack applies to |
| [`generatedModules`](#generatedmodules) | a library module a code generator copied into the project |
| [`discoveryInputs`](#discoveryinputs) | files outside the source that the pack reads |
| [`projectHelpers`](#projecthelpers) | functions the project wrote around the library |
| [`graphqlClients` and the client bindings](#graphql-clients) | which service a GraphQL operation goes to |
| [`transparentWrappers`](#transparentwrappers) | a library wrapper that returns the function it was given |
| [`parameterSuppliers`](#parametersuppliers) | a parameter decorator whose call is the injected value |
| [`classBodies`](#classbodies) | what a library reads out of a class body, such as an ORM's associations |
| [`words`](#words) | what a library's own calls give back, in a language without declared return types |
| [`environmentObjects`, `libraryEnvVars`](#environmentobjects-and-libraryenvvars) | environment reads the code doesn't spell out |
| [`streamObjects`](#streamobjects) | the process's output streams |
| [`contractReading`](#contract-reading) | a framework's own declared responses |

## The `PatternPack` interface

```typescript
interface PatternPack {
  name: string;
  protocol: string;
  languages: string[];
  discovery: DiscoveryPattern[];
  terminals: TerminalPattern[];
  inputMapping: InputMappingPattern;

  // Everything below is optional.
  version?: string;
  contractReading?: ContractPattern;
  requestSpelling?: RequestSpellingMetadata;
  servedBeside?: ServedBesideDeclaration;
  responseSemantics?: ResponsePropertyMapping[];
  failureDelivery?: "response" | "exception";
  redirectDelivery?: "followed" | "response";
  requestRecognizers?: RequestRecognizer[];
  rpcRecognizers?: RpcRecognizer[];
  invocationRecognizers?: InvocationRecognizer[];
  accessRecognizers?: AccessRecognizer[];
  subUnits?: (parent, ctx) => DiscoveredSubUnit[];
  classBodies?: ClassBodyDeclaration[];
  words?: PackWords;
  requiresImport?: string[];
  requiresText?: string[];
  generatedModules?: {
    of: string;
    markers?: string[];
    dirs?: (fromDir: string) => readonly string[];
    files?: Array<{ suffix: string; header: string; of?: string }>;
  };
  projectHelpers?: ProjectHelpers;
  transparentWrappers?: TransparentWrapper[];
  parameterSuppliers?: Array<{ module: string; name: string }>;
  environmentObjects?: string[];
  streamObjects?: string[];
  exitCodeWrites?: string[];
  argumentParsers?: ArgumentParser[];
  libraryEnvVars?: Array<{ module: string; prefixes?: string[]; names?: string[] }>;
  discoveryInputs?: (files: readonly string[]) => string[];
  declarations?: PackDeclarations;
  // The Apollo client pack also sets the graphqlClient* fields.
}
```

`pack()` from `@suss/recognize` builds the whole object for a pack that only declares calls. A pack that also discovers units writes the object itself, and fills the recognizer fields from its declarations.

A TypeScript pack is a `PatternPack`. A Python pack is a `PythonPack` and a Ruby pack a `RubyPack`, each with its own route and job patterns.

All three take the same declarations from `@suss/recognize` for the calls a library offers, such as a store's queries, a client's requests or a callback the library runs later. Every adapter runs those declarations the same way, and [Declared calls](#declared-calls) shows how they are written. The discovery patterns that say they are read through the module ops, `testCases` and `routeTable` are declared the same way in every language.

### Protocol

`protocol` is the transport class the boundary crosses. The framework is recorded separately, in `BoundaryBinding.recognition`, which comes from `pack.name`.

The shipped packs use these strings:

| `protocol` | Used by |
|---|---|
| `"http"` | any HTTP-transported boundary: REST providers and clients, and GraphQL over HTTP. OpenAPI and CloudFormation contracts are HTTP too. |
| `"in-process"` | boundaries without a network hop: React components, package-export call sites, Node's own runtime surface, the test runners, and Prisma, Drizzle, TypeORM and Mongoose |
| `"grpc"`, `"connect"` | the gRPC servers and clients |
| a job system's own name | BullMQ, Celery, Sidekiq and Active Job, and `"message-bus"` for NestJS microservices |
| the wire a declared pack reaches | the packs `pack()` builds, which take it from the wire their declarations reach: `"postgresql"`, `"redis"`, `"sqs"`, `"gcp.bigquery"` and the like |

Reuse a string when your pack pairs the way an existing protocol pairs and its payloads mean the same things. Otherwise pick a new one that describes a transport instead of a library.

A React boundary uses `"in-process"`. React isn't a protocol, because it has no wire format. [Boundary semantics](/theory/boundary-semantics) explains how transport and semantics are kept apart.

### `servedBeside`

`servedBeside` is for a REST framework pack. It says what else in the framework serves a request that doesn't match any of the routes, and where the pack reads each one.

`suss check` reports a call to a missing route ([`restMethodOnUnknownPath`](/reference/findings/rest#restmethodonunknownpath)) only in a service whose packs all state it. A pack that leaves it out keeps its routes out of that check, since an unmatched path could then mean suss didn't read what serves it.

```typescript
servedBeside: {
  pages: [{ filePattern: "**/app/**/page.tsx", path: APP_ROUTES }],
  staticDirectories: ["public"],
  config: {
    files: ["next.config.ts"],
    rules: [{ key: "rewrites", by: "rewrite" }],
    unread: ["basePath"],
  },
  middleware: { files: ["middleware.ts"], export: "config", property: "matcher" },
  servingCalls: [{ module: "express", names: ["static"], by: "static" }],
  patternSyntax: "pathToRegexp",
}
```

| Field | What it says | Default |
|---|---|---|
| `pages` | The files the framework serves a page from, each read for its path the way a route file is. `suffixed` marks a page served with text after its last segment, as `/sitemap.xml` is for `app/sitemap.ts`. | unset |
| `staticDirectories` | The directories whose files are served at their own path. | unset |
| `config` | Which config file to read (`files`), the keys whose function returns rules with a `source` (`rules`), and the keys suss doesn't read (`unread`), any of which makes every path uncertain. | unset |
| `middleware` | Which file exports a matcher for the function that runs in front of the routes. A file without a matcher covers every path. | unset |
| `servingCalls` | The library functions whose result serves requests when the pack's mount method is handed it. A mount of anything else the pack can't follow covers its prefix. | unset |
| `patternSyntax` | How `config` and `middleware` write a path. | `"routePath"`, the pack's own route syntax |
| `inert` | The methods and attributes of an app or a router that can't serve a request, such as Express's `listen` or `locals`. Any other method the pack doesn't register with may serve any path. | unset |
| `runners` | Library calls that are handed an app and serve it as it is, such as `http.createServer(app)`. An app handed to any other library call may serve any path. | unset |

The Next.js, Express and Rails packs state this. The adapter writes what it found on every route the pack recognized, under `metadata.servedBeside`.

A `PythonPack` states the same under `servedBeside` as a list of `servers`: the app, a router or a blueprint. Each one lists the paths it serves by itself, its static folder, and the calls on it that mount another app, add a route, add middleware or add an error handler. The FastAPI and flask-restx packs state this, and the Python adapter's DESIGN.md says how each part is read.

### `requestSpelling`

```typescript
requestSpelling?: {
  headers?: { path: string[]; saysWhichField: boolean };
  query?: { path: string[]; saysWhichField: boolean };
  params?: { path: string[]; saysWhichField: boolean };
  body?: { path: string[]; saysWhichField: boolean };
}
```

`requestSpelling` is for a REST framework pack too. It says where a handler reads each part of the request, in the words `inputMapping` gives the parameters. The adapter writes it on every route the pack recognizes. The intent pass then rewrites the route's reads into the sections an author writes under `receives`.

The Express pack reads every part off the request object:

```ts
requestSpelling: {
  headers: { path: ["request", "headers"], saysWhichField: true },
  query: { path: ["request", "query"], saysWhichField: true },
  params: { path: ["request", "params"], saysWhichField: true },
  body: { path: ["request", "body"], saysWhichField: true },
},
```

Leave a section out when the framework doesn't have a path for it. Set `saysWhichField: false` when a read under the path never says which field it wanted. Lambda hands the body over as a string the handler parses, and Hono puts a header's name in a call argument.

Express, Fastify, Hono, Lambda, FastAPI, flask-restx and Rails state it. A `PythonPack` and a `RubyPack` take the same field.

## `DiscoveryMatch` variants

Each entry in `discovery` is a `DiscoveryPattern`. Its `match` is one of the variants below, and its other fields say what kind of unit it finds and how that unit's boundary is read.

```typescript
interface DiscoveryPattern {
  kind: string;
  match: DiscoveryMatch;
  bindingExtraction?: BindingExtraction;
  binding?: DeclaredBinding;
  mount?: { method: string; prefixPosition: number; targetPosition: number };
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
mount?: { method: string; prefixPosition: number; targetPosition: number }
```

On a `registrationCall` pattern, `mount` says how the routable it discovers can itself be mounted under a prefix.

| Field | What it does | Default |
|---|---|---|
| `method` | The method that mounts a sub-router at a prefix, `"use"` or `"route"`. | required |
| `prefixPosition` | Which argument is the prefix. | required |
| `targetPosition` | Which argument is the mounted router or app. | required |

```ts
app.use("/api", ordersRouter);      // Express: { method: "use", ... }
app.route("/api", ordersApp);       // Hono:    { method: "route", ... }
```

The adapter composes the prefix into the path of every route on the mounted value. It follows the value through an import to whichever file declares it, and a mount nested deeper composes too.

A mount whose prefix isn't a string literal, or whose target can't be followed to a concrete value, doesn't add anything. The routes under it keep the path they were written with.

#### `wraps`

```typescript
wraps?:
  | { method: string; targetPosition: number; scopePosition?: number; arity?: number; ... }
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
| `resultParam` | The parameter that receives a value the framework worked out first, such as the outcome of validating a request. | unset |

```ts
app.use(requireAuth);                       // { method: "use", targetPosition: 0, continuationParam: 2 }
app.use((err, req, res, next) => { ... });  // continuationParam: 3, throwParam: 0, arity: 4
```

Express tells its error handlers apart from its middleware by `arity` alone, because both are registered with `app.use(fn)`. Express and Hono use this, through `wrapperDiscovery`.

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
{ type: "fileConvention"; filePattern: string; exportNames: string[] }
```

`fileConvention` picks out units by where the file is and what it exports.

| Field | What it does | Default |
|---|---|---|
| `filePattern` | A glob the file's path has to match. | required |
| `exportNames` | The exports that are units. | required |

```ts
{ type: "fileConvention", filePattern: "**/pages/api/**/*", exportNames: ["default"] }
```

Next.js uses it twice: `**/app/**/route.{ts,tsx,js,jsx,mts,mjs}` exporting `GET`, `POST` and the rest, and `**/pages/api/**/*` exporting `default`.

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
| `globalPrefix` | The call that puts one path in front of every route. | unset |
| `versioning` | How a route states an API version and how the application serves one, NestJS's `@Controller({ version })` with `app.enableVersioning()`. | unset |
| `declaredStatuses` | Decorators on a route or its class that list a status it can respond with, such as `@ApiNotFoundResponse()`. A check doesn't expect a path to produce these. | unset |

```ts
@Controller("users")
class UsersController {
  @Get(":id")
  find(@Param("id") id: string) { ... }
}
```

The pair above gives `/users/:id`, and a constant passed by name resolves to the string it was written with. NestJS REST declares it with `{ Get: "GET", Post: "POST", ... }`. NestJS microservices declares it for `@EventPattern` and `@MessagePattern`.

Three optional fields cover how the framework sets a status and a path that the handler doesn't write itself:

```ts
const app = await NestFactory.create(AppModule);
app.setGlobalPrefix("v2", { exclude: ["health"] });

@Post()
@HttpCode(202)
create(@Body() order: CreateOrder) { ... }
```

- `defaultStatusCodes` is for the verbs where the status differs from the terminal's `defaultStatusCode`. NestJS REST declares `{ Post: 201 }`.
- `statusCodeDecorator` is the decorator that sets a status, here `@HttpCode` imported from `importModule`. The `create` above responds `202`. The decorator wins over `defaultStatusCodes`.
- `globalPrefix` describes the call that serves the routes above under `/v2`. `application` says how the application object is made, here `NestFactory.create` with `NestFactory` imported from `@nestjs/core`, and a call on any other object isn't read.
- `exclude` says where the call's second argument lists routes the prefix leaves out: under `option`, as a path or as an object with the path under `pathKey` and the method under `methodKey`. `methods` maps each member of the library's method enum, by its number, to a verb, with `*` for every verb.

The file has to import at least one of the method decorators from `importModule`, or the pattern doesn't discover any units in it. The prefix applies only when every such call in the run agrees on it.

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
{ type: "manifest"; entries: (filePath: string) => ManifestEntry[] }
```

`manifest` finds the functions a deploy manifest beside the project says the platform calls in a file. The pack reads the manifest and returns one entry per function.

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
}
```

`decoratedMethod` finds GraphQL resolvers written as decorated methods, the way NestJS declares them. It selects units the same way `decoratedRoute` does, then reads a resolver from each one.

| Field | What it does | Default |
|---|---|---|
| `importModule` | The modules a method decorator has to be imported from. | required |
| `classDecorators` | The class decorators to match. The first one found on a class supplies the type when the map doesn't. | required |
| `methodDecorators` | The method decorators that mark a resolver, such as `["Query", "Mutation", "ResolveField", "Subscription"]`. | required |
| `methodDecoratorTypeMap` | The decorators that set their own type, and the type each one sets. | required |

```ts
@Resolver(() => User)
class UserResolver {
  @Query(() => User)
  user(@Args("id") id: string) { ... }

  @ResolveField()
  posts(@Parent() user: User) { ... }
}
```

`@Query` puts its field on the root `Query` type however the class is decorated. It goes in the map. `@ResolveField` needs the class to say which type. It stays out of the map, and `@Resolver(() => User)` on the class supplies the type. The field name is the method's name unless the decorator overrides it with `@Query(() => User, { name: "foo" })`.

When neither the map nor the class decorator gives a type, the binding goes out without one and doesn't pair. Python decorators go through `decoratedFunctionRoute` and `decoratedClassRoute`, which the Python adapter defines for itself. See [Read Python or Ruby](/guides/python-and-ruby).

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

A library whose calls state their own method and URL, such as fetch, axios, requests, httpx, aiohttp, Faraday and Net::HTTP, declares its requests with `@suss/recognize`'s `httpRequests` instead, as [Client requests](#client-requests) shows.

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
}
```

| `channel` | What it reads | Used by |
|---|---|---|
| `decoratorArgument` | the decorator that selected the handler. `@EventPattern("order.placed")` gives `order.placed` | NestJS microservices |
| `callArgument` | the call a `callbackArgument` match found the function in. `new Worker("emails", processor)` gives `emails` | BullMQ |
| `literal` | a channel the library fixes | |
| `unstated` | suss knows the message bus but not the channel, and the binding pairs the way any null channel pairs | |

A constant passed by name is followed to the string it was written as, and a channel that doesn't settle to one string is left null.

## `TerminalMatch` variants

Each entry in `terminals` is a `TerminalPattern`. Its `match` is one of the variants below.

```typescript
interface TerminalPattern {
  kind: "response" | "throw" | "return" | "render" | "delegate" | "exit";
  match: TerminalMatch;
  extraction: TerminalExtraction;
  inEveryUnit?: boolean;
  producesResponse?: boolean;
  thrownStatusFields?: string[];
}
```

| Field | What it does | Default |
|---|---|---|
| `kind` | What the terminal produces. An `exit` ends the process, and the status it extracts is the exit code. | required |
| `match` | Which code counts, as one of the variants below. | required |
| `extraction` | Where the status code and body come from. See [`TerminalExtraction`](#terminalextraction). | required |
| `inEveryUnit` | Reads the terminal in every unit, whichever pack found it. See [Process exit](#process-exit). | unset |
| `producesResponse` | On a throw terminal, says the framework turns the thrown status into the wire response. See [`throwExpression`](#throwexpression). | unset |
| `thrownStatusFields` | On a throw terminal, the fields of the thrown value the framework sends as the status when no handler of the app responds, tried in order. See [`throwExpression`](#throwexpression). | unset |

### `returnShape`

```typescript
{ type: "returnShape"; requiredProperties?: string[] }
```

`returnShape` matches a return of an object literal.

| Field | What it does | Default |
|---|---|---|
| `requiredProperties` | Properties the object has to have. They keep the terminal from matching arbitrary literals. | unset |

```ts
return { status: 404, body: { error: "not found" } };
```

ts-rest and React Router use it. When the extraction doesn't pick a property, the body is the whole returned object.

### `returnStatement`

```typescript
{ type: "returnStatement"; excludeCallReturns?: boolean }
```

`returnStatement` fires on any return, whatever the value, and records it as `Output.return`.

| Field | What it does | Default |
|---|---|---|
| `excludeCallReturns` | Skips a bare `return;` and a `return <call>` or `return new <Ctor>(...)`. | `false` |

```ts
return reply.send(user);   // skipped with excludeCallReturns, read by parameterMethodCall
return user;               // still matches
```

Every client pack uses it as its primary terminal, and so do the packs whose units return arbitrary values (package-exports, the NestJS packs, Apollo, React, Next.js server actions, Cloudflare Workers).

Fastify sets `excludeCallReturns: true`. Without it, `return reply.send(...)` would fire twice, once here and once as a `parameterMethodCall` on the inner call. `await`, `as`, parentheses and non-null wrappers are stripped before the check. Bare value returns (`return user`, `return { id }`, `return await db.find(id)`) still match.

### `parameterMethodCall`

```typescript
{
  type: "parameterMethodCall";
  parameterPosition: number;
  methodChain: string[];
  passThroughMethods?: string[];
}
```

`parameterMethodCall` matches a method call on a particular parameter.

| Field | What it does | Default |
|---|---|---|
| `parameterPosition` | Which parameter is the response object, 1 for Express's `res`. | required |
| `methodChain` | The methods called in order. An empty chain matches any call. | required |
| `passThroughMethods` | Methods that return the response itself and don't change anything the terminal reads. They may appear anywhere in the chain. | unset |

```ts
res.status(201).json(order);   // position 1, chain ["status", "json"]
c.json(order, 201);            // position 0, chain ["json"]
```

With `set` in `passThroughMethods`, `res.set(h).status(201).json(b)` still matches `["status", "json"]`. Express, Fastify, Hono and Next.js use it. Express is the one that needs the pass-through list.

### `throwExpression`

```typescript
{ type: "throwExpression"; constructorPattern?: string }
```

`throwExpression` fires on a `throw`. Almost every framework pack declares one.

| Field | What it does | Default |
|---|---|---|
| `constructorPattern` | Text the thrown expression has to match. | unset, which matches any throw |

```ts
throw new HTTPException(404, { message: "no such order" });
```

Set `producesResponse: true` on the terminal when the framework turns the thrown status into the wire response, which HTTP packs do. A pack reading a non-HTTP code space off a throw leaves it off and the throw stays a throw.

Set `thrownStatusFields` when the framework reads the status off the thrown value instead. Express sends `err.status`, or else `err.statusCode`, and its pack declares `["status", "statusCode"]`:

```ts
class NotFound extends Error { status = 404; }
throw new NotFound();                                    // 404
throw Object.assign(new Error("gone"), { status: 410 }); // 410
```

The throw stays a throw, and the app's own error handlers see it first. When no handler responds, the route sends the status.

### `functionCall`

```typescript
{ type: "functionCall"; functionName: string; requiresImport?: string[] }
```

`functionCall` matches a call to a named function.

| Field | What it does | Default |
|---|---|---|
| `functionName` | The callee as the code writes it: a name, such as `json`, or a name and one member, such as `NextResponse.json`. | required |
| `requiresImport` | Matches only when the name was imported from one of these modules, by prefix. For a name and a member, the name before the dot is the one checked. | unset |

```ts
return json(user);
return redirect("/orders");
return NextResponse.json(order, { status: 201 });
```

React Router, Next.js, Cloudflare Workers and Node use it. A call matches only when its callee is written the way `functionName` is. `res.json(...)` doesn't match `functionName: "json"`, and `process.exit(1)` matches `functionName: "process.exit"`. A returned `new Response(...)` matches `functionName: "Response"` too.

Set `requiresImport` whenever the function belongs to a library. Matching on a bare name otherwise picks up a project's own helper of the same name, and reading a library's argument order into one of those gives a wrong answer at high confidence.

For a project's own response helper, declare the envelope with a `returnShape` terminal instead. The adapter follows a returned call into the project and reads the helper's parameters, which covers the helper whatever it is called and whatever order its arguments come in.

#### Process exit

A runtime's own way of ending the process is a `functionCall` terminal too, with `kind: "exit"` and `inEveryUnit: true`. The Node pack declares `process.exit` that way:

```ts
{
  kind: "exit",
  inEveryUnit: true,
  match: { type: "functionCall", functionName: "process.exit" },
  extraction: { statusCode: { from: "argument", position: 0 }, defaultStatusCode: 0 },
}
```

`inEveryUnit` has the adapter read the terminal in every unit, whichever pack found it, the way a recognizer fires in every unit. The pack that declares it doesn't discover any units itself.

An `exit` terminal ends the path it's on. The statements after `process.exit(1)` aren't on that path, and the status it extracts is the exit code. The pack's `exitCodeWrites` says where a program assigns the code instead, `process.exitCode`, and the adapter follows that value back to the functions whose return ends up there.

#### `argumentParsers`

A command-line parser is declared under `argumentParsers` on the pack, and is read in every unit too:

```ts
{ module: "node:util", name: "parseArgs", argument: 0, argsKey: "args", optionsKey: "options" }
```

| Field | What it does |
|---|---|
| `module`, `name` | The module that exports the parser, and the name it exports it under. |
| `argument` | Which argument is the settings object. |
| `argsKey` | The settings key the command-line arguments are passed under. |
| `optionsKey` | The settings key whose object has one key per flag. |

At a call to it, the adapter takes the settings object at `argument`. When the value under `argsKey` is one of the unit's parameters, it records an input read of `--<key>` off that parameter for every key of the object under `optionsKey`. An intent document then lists the command's flags under `receives` as `"args.--dir"`.

### `jsxReturn`

```typescript
{ type: "jsxReturn" }
```

`jsxReturn` fires on a return whose value is a JSX element or fragment. The root element or component name is recorded on the terminal.

```tsx
return <OrderList orders={orders} />;
```

The React and React Router packs use it to classify component output as a `render`.

### `functionFallthrough`

```typescript
{ type: "functionFallthrough" }
```

When the last statement of a body is neither a return nor a throw, the body ends in an implicit fall-through, and `functionFallthrough` fires there.

```ts
useEffect(() => {
  document.title = title;
});   // fires at the end of the callback
```

Without it, a handler that only runs side effects comes out without any transitions. A pack for callback bodies should include it. An HTTP pack that always expects an explicit return should leave it out. The NestJS packs, Apollo, AWS Lambda and Cloudflare Workers include it.

### `parameterCall`

```typescript
{ type: "parameterCall"; parameterPosition: number; ofEnclosingFunction?: boolean }
```

`parameterCall` matches a call to the parameter at that position, such as `next()` inside middleware.

| Field | What it does | Default |
|---|---|---|
| `parameterPosition` | Which parameter is called. | required |
| `ofEnclosingFunction` | The parameter belongs to the function the unit is written inside, the way a wrapper factory's closure calls the handler the factory was given. | unset |

```ts
app.use((req, res, next) => {
  next();   // the wrapper hands control on, so this path ends in a delegate output
});
```

Packs don't declare this. The adapter builds it from `wraps.continuationParam`. A wrapper path that hands control on ends in a `delegate` output, and a path that responds first doesn't.

## `TerminalExtraction`

```typescript
{
  statusCode?:
    | { from: "property"; name: string }
    | { from: "argument"; position: number; minArgs?: number }
    | { from: "argumentProperty"; position: number; name: string }
    | { from: "constructor"; codes: Record<string, number> }
    | { from: "argumentConstructor"; position: number; codes: Record<string, number> };
  body?:
    | { from: "property"; name: string; unwrapJsonStringify?: boolean }
    | { from: "argument"; position: number; minArgs?: number };
  defaultStatusCode?: number;
}
```

Both fields are optional. Not every terminal has a body, and not every one has a status code.

| Source | What it reads | Example |
|---|---|---|
| `statusCode` from `"property"` | a property of the returned object | `{ status: 200 }` with `name: "status"` |
| `statusCode` from `"argument"` | an argument | `res.status(200)` with `position: 0` |
| `statusCode` from `"argumentProperty"` | a property of an argument | `NextResponse.json(body, { status: 404 })` |
| `statusCode` from `"constructor"` | the thrown class's name, looked up in `codes` | `throw new NotFound()` with `{ NotFound: 404 }` |
| `statusCode` from `"argumentConstructor"` | the class of an argument, for a wrapped error | `throw wrap(new HttpError.NotFound("..."))` |
| `body` from `"property"` | a property of the returned object | `{ body: data }` with `name: "body"` |
| `body` from `"argument"` | an argument | `res.json(data)` with `position: 0` |
| `defaultStatusCode` | the framework's own default, when extraction doesn't find a number | Express's `res.json()` sends 200 |

`minArgs` handles an overloaded signature where the same position means different things depending on arity. Express's `res.redirect(url)` has the URL at position 0 and `res.redirect(301, url)` has the status there. `minArgs: 2` extracts from position 0 only when the call has at least two arguments.

`from: "constructor"` maps constructor names to status codes, for error libraries that encode the code in the exception type. Resolution tries the full text first and then the last dot-segment. `throw new HttpError.NotFound()` looks up `codes["HttpError.NotFound"]`, then `codes["NotFound"]`.

That lets a pack write `{ NotFound: 404 }` once and cover both `NotFoundError` and `createError.NotFound`. `argumentConstructor` is the same thing one level in, reading the class off the argument at `position`. Both sources apply only to a `throwExpression` match, and return null anywhere else.

`unwrapJsonStringify` unwraps a `JSON.stringify(x)` initializer back to the type of `x`. That covers the Lambda-proxy convention, where `body` contains the serialized payload instead of the payload itself. It's off by default.

`defaultStatusCode` covers a call that doesn't take a status. Hono's `c.json(body)` sends 200 and `c.redirect(url)` sends 302. Both terminals declare it. On a `kind: "response"` `returnStatement` terminal it's how Fastify maps `return user` to a 200.

## `InputMappingPattern` variants

### `positionalParams`

```typescript
{ type: "positionalParams"; params: Array<{ position: number; role: string }> }
```

`positionalParams` assigns fixed roles by position.

| Field | What it does | Default |
|---|---|---|
| `params` | Each position, and the role the parameter there takes. | required |

```ts
{ type: "positionalParams", params: [{ position: 0, role: "request" }, { position: 1, role: "response" }, { position: 2, role: "next" }] }
```

Express declares `(req, res, next)` as above, and Hono declares one parameter with the role `context`. A position the function doesn't declare is skipped.

### `objectParam`

```typescript
{
  type: "objectParam";
  paramPosition?: number;              // defaults to the first parameter
  knownProperties: Record<string, string>;
  wholeParamRole?: string;             // defaults to "request"
}
```

`objectParam` handles one object parameter whose properties are the inputs. React Router passes `{ params, request }` and ts-rest passes `{ params, body, query }`.

| Field | What it does | Default |
|---|---|---|
| `paramPosition` | Which parameter is the object. | the first parameter |
| `knownProperties` | Each property, and the role an input bound from it takes, such as `{ params: "pathParams" }`. A name not listed keeps the name it was bound under. | required |
| `wholeParamRole` | The role of the single input a handler gets when it takes the object whole. | `"request"` |

A handler that destructures gets one input per name it binds, with the role `knownProperties` gives the property the name takes. A handler that takes the object whole gets a single input with the role from `wholeParamRole`, because the source doesn't say which properties it reads.

```ts
export async function loader({ params }: LoaderFunctionArgs) { ... }
// one input: name "params", role "pathParams"

export async function loader({ params: p }: LoaderFunctionArgs) { ... }
// one input: name "p", role "pathParams"

export async function loader({ params: { id } }: LoaderFunctionArgs) { ... }
// one input: name "id", role "pathParams", field "id"

export async function loader(args: LoaderFunctionArgs) { ... }
// one input: name "args", role "request"
```

### `componentProps`

```typescript
{ type: "componentProps"; paramPosition: number; wholeParamRole?: string }
```

`componentProps` reads component props. The prop names are whatever the component author wrote. A pack can't list them in advance.

| Field | What it does | Default |
|---|---|---|
| `paramPosition` | Which parameter is the props object. | required |
| `wholeParamRole` | The role of the single input when the parameter isn't destructured. | `"props"` |

A destructured parameter gives one input per bound name, with the prop the name takes as its role. An undestructured one gives a single input with the role from `wholeParamRole`, which defaults to `"props"`.

```tsx
function OrderRow({ order, onCancel }: OrderRowProps) { ... }
// two inputs, with the roles "order" and "onCancel"

function OrderRow(props: OrderRowProps) { ... }
// one input: name "props", role "props"
```

Each input records the prop's type text, and the comparison of a component's props reads it. The React pack uses it.

### `decoratedParams`

```typescript
{ type: "decoratedParams"; decoratorRoleMap: Record<string, string>; defaultRole?: string }
```

`decoratedParams` takes roles from parameter decorators.

| Field | What it does | Default |
|---|---|---|
| `decoratorRoleMap` | Each decorator's name, and the role it gives the parameter. | required |
| `defaultRole` | The role of a parameter whose decorators aren't in the map. | unset (the parameter is skipped) |

```ts
user(@Args("id") id: string, @Parent() parent: User) { ... }
// two inputs, with the roles "args" and "parent"
```

The adapter looks each of a parameter's decorators up in the map and takes the first that is there. Skipping an undecorated parameter keeps an injected service out of the inputs.

The NestJS packs use it, GraphQL with `{ Args: "args", Parent: "parent", Context: "context", Info: "info" }`. Decorators are matched by name alone. Two frameworks declaring `@Args` both map.

### `allPositional`

```typescript
{ type: "allPositional"; defaultRole?: string }
```

`allPositional` gives one input per declared parameter, in source order, with the parameter's own name as its role.

| Field | What it does | Default |
|---|---|---|
| `defaultRole` | A role every input takes instead of its name. | unset |

```ts
export function cancelOrder(ctx, { userId }) { ... }
// two inputs, with the roles "ctx" and "userId"
```

It's used where a framework doesn't declare a set of roles and the name a caller sees is the role: the reachable-closure pass, the package-exports pack, and Next.js server actions. Destructured parameters are captured the way `objectParam` captures them. `(ctx, { userId })` gives two inputs.

## Declared calls

Most of what a library does inside a unit is a call: a query, a send, a request. A pack declares each kind of call it reads with a builder from `@suss/recognize`, and every adapter runs the declaration through the same ops over its facts. [Build a pack](/packs/recognize/) walks through each builder with worked examples in TypeScript, Python and Ruby.

```ts
import { declaredBy, pack, storageCalls } from "@suss/recognize";

const COMMANDS = storageCalls({ system: "redis", client: declaredBy("ioredis") })
  .methods({
    get: { kind: "read", selector: { at: 0 } },
    set: { kind: "write", selector: { at: 0 } },
  })
  .example('redis.get("user_online:42")');

export function redisFramework() {
  return pack("redis", [COMMANDS], {
    languages: ["typescript", "javascript"],
    recognizedAs: "@suss/framework-redis",
  });
}
```

A declaration is a chain. It starts at the receiver a call is made on, here one whose method `ioredis` declared. `constructedFrom`, `imported`, `typed`, `returnedBy`, `global` and the others in `@suss/recognize` say other ways a receiver can come from the library.

The methods table says which calls count and what each one reads. `.example(...)` gives one call the declaration matches. A pack's test runs it with `runExamples`, and pack health lists a declaration without an example.

| Builder | What it records | Used by |
|---|---|---|
| `storageCalls` | a read or a write of a store, with its container and fields | Prisma, DynamoDB, Redis, SQLAlchemy |
| `sqlStatements` | the tables a SQL statement reads and writes | pg, pg-ruby, BigQuery |
| `messageSends`, `messageReceives` | a send to a queue or topic, and the fields a consumer reads | SQS, SNS, EventBridge, BullMQ |
| `unitInvokes` | a call that runs a deployed function | AWS Lambda |
| `httpRequests` | the request a client call sends | fetch, axios, requests, httpx, aiohttp, Faraday, Net::HTTP |
| `callbacks`, `renderedProps` | a function the library runs later, scheduled or claimed as a separate unit | Node's timers, React's effects and handlers, TanStack Query |
| `runtimeReads`, `schemaReads` | a read of the environment, directly or through a schema | Node, Cloudflare Workers |
| `streamWrites` | a write to stdout or stderr | Node |

`pack(name, declarations, spec)` builds the whole `PatternPack` for a pack that only declares calls. It takes the import gate from the modules the chains start at, the protocol from the wire they reach, and the recognizer fields below.

A pack that discovers units as well writes its object by hand and fills the fields from the same declarations. A `PythonPack` or `RubyPack` takes the same recognizer fields.

| Helper | Fills |
|---|---|
| `requestRecognizersOf` | `requestRecognizers` |
| `subUnitsOf` | `subUnits` |
| `declarationsIn` | `declarations`, for the pack health report |

### Client requests

A client pack declares the requests a library's calls send with `httpRequests`, and lists the compiled chains under `requestRecognizers`. The adapter makes each function that makes one of those calls a `client` unit of the route in its URL. A client pack's `discovery` is empty:

```ts
const AXIOS = imported({ from: ["axios"], named: ["default"] });

requestRecognizers: requestRecognizersOf([
  httpRequests({ client: anyOf(AXIOS, returnedBy("create", AXIOS)) })
    .methods({ get: { sends: "GET", url: { at: 0 }, options: { at: 1 } } })
    .calls({ sends: { from: { at: 0, property: ["method"] }, default: "GET" }, url: { at: 0, property: ["url"] } })
    .baseUrl({ at: 0, property: ["baseURL"], joins: "appended" })
    .response({ ...clientResponseOf(RESPONSE), redirectOption: { name: "maxRedirects", handsBack: [0] } }),
]),
```

- `.methods(table)` says what each method sends. `sends` is the verb as written, or where the call states one, with a `default` for a call that doesn't state one. `url` says where the URL is, and `options` where the options object is. `verbs({ get: "GET", post: "POST" }, { at: 0, keyword: "url" })` writes the common case of one entry per verb.
- `.calls(meaning)` says what a call of the client itself sends, as `fetch(url)` or `api({ url })` on an instance.
- `.baseUrl(pick)` reads the base URL off the construction the call's receiver was made by, as `axios.create({ baseURL })` or `httpx.Client(base_url=...)` states it. A call that passes an empty path goes to the base.
- `.response(response)` says what the caller reads off the response and how the library hands back a refusal or a redirect, as [`responseSemantics` and `failureDelivery`](#responsesemantics-and-failuredelivery) describe. `redirectOption` says which option makes one call hand a redirect back.

`.baseUrl` takes these options for how the library puts a path under the base:

| Option | What it says |
|---|---|
| `joins: "appended"` | The path goes after the base with one slash, with dot segments removed. |
| `joins: "resolved"` | The path resolves the way a browser resolves a link. A path that starts with `/` replaces the base's path. |
| `joins: "asWritten"` | The path goes to the base's host as the call writes it, as a Net::HTTP connection sends it. |
| `trailingSlash: "required"` | The library refuses a base whose path doesn't end with `/`, as aiohttp does. |
| `trailingSlash: "added"` | The library ends the base's path with `/` itself, as httpx does. |
| `schemeRelative: "path"` | The library reads a URL starting with `//` as a path under the base, as Faraday does to keep the request on the base's host. |
| `reads: "host"` | Reads a builder's host and port, for a library that takes the host apart from the path. |

For a library that takes the host apart from the path, as Ruby's `Net::HTTP.get(host, path)` does, the pack writes `hostFirst` on a method's URL, and reads a builder's host and port with `reads: "host"` on `.baseUrl`. A client built from a contract, as ts-rest's `initClient` builds one, is a [`clientCall`](#clientcall) pattern instead.

### `responseSemantics` and `failureDelivery`

```typescript
responseSemantics?: Array<{
  name: string;
  access: "property" | "method";
  semantics: { type: "statusCode" | "statusRange" | "body" | "headers"; min?; max? };
}>;
failureDelivery?: "response" | "exception";
redirectDelivery?: "followed" | "response";
```

`responseSemantics` describes what a property on the client's response object means. With it, the adapter turns `.ok` into a status range and `.json()` into a body. The fetch, axios and ts-rest packs declare it.

| Field | What it records | Default |
|---|---|---|
| `failureDelivery` | How the client hands back a refused request. With `"response"` the caller reads the status off a response, as with fetch, requests, httpx, Faraday and Net::HTTP. With `"exception"` every non-2xx reaches the caller through a `catch`, as with axios, and there is no status for a guard to read. | `"response"` |
| `redirectDelivery` | The same for a redirect. fetch, axios, requests and aiohttp follow it (`"followed"`), and httpx, Faraday and Net::HTTP hand the 3xx back (`"response"`). | `"response"` |

A client declared with `httpRequests` states the same things on its chain's `.response(...)`: which members give the status, the success flag, the body and the headers, and the two deliveries.

A TypeScript pack builds that from its pack fields with `clientResponseOf`. A Python or Ruby client pack writes it out, as the requests pack writes `{ statusCode: ["status_code"], success: ["ok"], body: ["json", "text", "content"] }`.

`plainObject: true` on the chain's response says the call resolves to a plain object, as axios's response and openapi-fetch's `{ data, error, response }` do. A function that returns a copy of it with only the body written over, `return { ...res, data: res.data.items }`, then hands the response to its caller, as one that returns the call does.

Leave `plainObject` off for a library whose response is a class instance: a spread copy of a fetch `Response` has no `ok` or `status`, since those are getters on the class.

### `messageReceives`

A pack declares a consumer's receive with `messageReceives`. The receive is read at a call of the language's decoder for the codec, and each envelope is the path from what the platform hands the handler to the encoded payload, outermost first:

```ts
messageReceives({
  wire: "aws_sqs",
  codec: "json",
  envelope: [
    { path: [{ read: "Records" }, { each: true }, { read: "body" }] },
    { from: typed({ from: ["aws-lambda"], named: ["SQSRecord"] }), path: [{ read: "body" }] },
  ],
});
```

It records a `message-receive` interaction without a channel, since the deployment says which queue the handler drains. The body's fields are the keys the handler reads off the decoded value, at the decode or through the one name it keeps it in.

| Step | What it reads |
|---|---|
| `read` | a property, or an entry with its key written out |
| `each` | the element a loop or a `map` callback is given |
| `from` | whether the value the last step reads off is declared as one of the types |

Ruby doesn't declare types. An envelope with `from` doesn't match anything in Ruby.

### `configuredSends`

A project that wraps its queue client never writes the SDK's send. The SDK declarations then don't see its sends. A [dependency stub](/guides/teach-a-dependency#the-spec-field) can say which of the project's own calls send, and `configuredSends(entry, wire)` from `@suss/recognize` turns one entry into `messageSends` declarations on the pack's wire.

An entry takes one of two forms:

| Form | Fields | Matches |
|---|---|---|
| A method on a receiver | `module`, `receiver`, `method`, `subjectArg`, `bodyArg` | `dispatcher.dispatch(subject, body)` on any value the program declares as the `receiver` type |
| An export | `module`, `export`, `subject: { at }`, `payload: { at }` | `publishEntry(...)` called bare or on the module, or `Ledger.append(...)` on an instance the class made or on the class itself |

The subject is the whole channel. Leave the body out when the call doesn't have a single body argument, and the send is recorded without one. The SQS and EventBridge packs take these entries as their `producers` option:

```ts
const producers = (options.producers ?? []).flatMap((producer) =>
  configuredSends(producer, "aws_sqs"),
);
```

## Recognizers

Recognizers fire on nodes inside a unit's body, whichever pack discovered the unit. A declared pack's recognizers come from `@suss/recognize`, and a pack can also write one as a function for a call that a builder doesn't describe.

```typescript
type InvocationRecognizer<TCtx = unknown> = (
  call: unknown,   // CallExpression handle, opaque at this level
  ctx: TCtx,       // adapter context, TsInvocationRecognizerContext for TypeScript
) => Effect[] | null;

type AccessRecognizer<TCtx = unknown> = (
  access: unknown, // property access, call, or tagged template
  ctx: TCtx,
) => Effect[] | null;
```

`invocationRecognizers` fire on every call expression in the body. `accessRecognizers` fire on every property access, and also on calls and tagged templates, since a library like Prisma takes its whole argument as one (`prisma.$queryRaw`). Both skip nested function bodies, which are their own units with their own dispatch.

`requestRecognizers` and `rpcRecognizers` are read by the adapter's client walk instead. Each one returns the requests or the rpcs a call makes, and the adapter builds a client unit around each.

### Recognizer rules

Every recognizer follows the same rules:

- **They fire across packs.** The Prisma pack's recognizer fires on Prisma calls inside an Express handler. Pack authors don't need to coordinate.
- **Returning effects adds them** to the enclosing default-branch transition, and the generic `invocation` effect is kept either way. Returning `null` or `[]` is the no-match path.
- **Deduping is the recognizer's job.** The dispatcher doesn't dedupe across calls. A recognizer that wants to fire once per identifier tracks that itself.
- **A recognizer that throws is caught**, logged to stderr with the file and line, and skipped for that one call. The run continues, and pack health lists the failure under the pack. That listing is how you know the pack's counts are low because a recognizer failed. TypeScript, Python and Ruby all do this.

Returning `null` means only "not my call". A field the pack couldn't read is a different thing: record the crossing and write null for the field. The binding builders throw on an empty string. A pack can't fake a value with one.

```ts
// The queue URL came from a variable. The send still happened.
messageBusBinding({
  recognition: "@suss/framework-aws-sqs",
  messageBus: "aws_sqs",
  channel: null,
});
```

### Recognizer context

Every adapter puts `ops` on `ctx`, the `CallOps` a declaration asks its questions of, and a declared recognizer doesn't read anything else. The Python and Ruby adapters put only `ops` on the context.

TypeScript's context, `TsInvocationRecognizerContext`, also has the call node, its source file and an `extractArgs()` helper. A recognizer written against those casts both arguments to that context. It runs only in TypeScript.

## Sub-units

```typescript
subUnits?: (parent: DiscoveredSubUnitParent, ctx: SubUnitOpsCarrier) => DiscoveredSubUnit[];

interface DiscoveredSubUnitParent {
  func: unknown;   // parent's function body handle
  name: string;    // e.g. "Counter"
  kind: string;    // e.g. "component"
}
```

`subUnits` returns extra units built from a parent's body. Use it when one construct the author wrote spawns several units that the runtime schedules, such as class-component lifecycle methods.

A callback handed to a call, such as a Node `setTimeout` callback, a `useEffect` body or a TanStack Query function, is declared with `callbacks(...)` in `@suss/recognize` instead. A function handed to a JSX attribute, such as a React event handler, is declared with `renderedProps(...)`. Both compile to this hook.

`ctx` is a `SubUnitOpsCarrier` from `@suss/extractor`, and every adapter passes one:

| Op | What it gives | Set by |
|---|---|---|
| `calls(parent)` | the calls the parent runs, as the same `CallOps` a recognizer gets | TypeScript, Python and Ruby |
| `elements(parent)` | the JSX elements the parent renders, with their attributes | TypeScript |
| `writes(parent, fn)` | whether the parent's body writes a function | TypeScript |
| `mentions(parent, word)` | whether the parent's file contains a word | TypeScript |

Returned units go through the same pipeline top-level units do, and each becomes its own `BehavioralSummary`.

Put `terminals` and `inputMapping` on a `DiscoveredSubUnit` when it's written differently from the defaults. Without them, a sub-unit is read with `return` and `throw` terminals and an empty positional mapping. An event handler with one argument passes `{ type: "positionalParams", params: [{ position: 0, role: "event" }] }`.

The parent's summary stops at every function a pack returned, and so does each sub-unit's. A timer callback written inside a click handler, with one pack returning the handler and another the callback, is read on the callback's summary and not on the handler's as well.

## Gates and per-project reading

### `requiresImport`

```typescript
requiresImport?: string[]
```

`requiresImport` gates the whole pack on its imports. The adapter's pre-filter only considers the pack applicable to files importing at least one of the listed modules, matched by prefix. `"@aws-sdk/client-sqs"` matches that module and any sub-path of it.

It's for recognizer-only packs that target one library: the SQS pack declares `["@aws-sdk/client-sqs"]` and the Prisma pack `["@prisma/client"]`. Without a gate the pack walks every file, which is correct and wasteful.

A discovery pattern has its own `requiresImport` for the same purpose, and an empty array is the deliberate "every file" choice. `pack()` writes the gate from the modules its declarations start at. The fetch pack doesn't set one, because `fetch` is a global.

`requiresText` lists words that also admit a file, when its text contains every one of them. A handler that writes its event's type in place doesn't import anything from the library. Its text is the only sign the pack has something to read there. The TypeScript adapter reads it.

### `generatedModules`

```typescript
generatedModules?: {
  of: string
  markers?: string[]
  dirs?: (fromDir: string) => readonly string[]
  files?: Array<{ suffix: string; header: string; of?: string }>
}
```

A library with a code generator can write its module into a directory the project picks. The project then imports it by relative path or through the tsconfig's `baseUrl` or `paths`. `requiresImport` doesn't match an import like that. This field lets such an import count as an import of `of`.

| Field | What it does | Default |
|---|---|---|
| `of` | The package the generated module is a copy of. | required |
| `markers` | Files the generator writes beside the module. A directory with one of them in it counts when a relative import points there. | unset |
| `dirs` | Given the directory of the importing file, the output directories the project's own configuration gives for that file. It's for a generator that doesn't leave a marker, or hasn't run yet. | unset |
| `files` | Files the generator writes among the project's own, told apart by the end of their name and a header, such as gRPC's `_pb2_grpc.py`. A file that matches counts as the library, and units aren't built from it. | unset |

With `dirs`, an import into one of those directories counts, by a relative or a bare specifier, even before the generator has run. A bare specifier counts only through these directories, since a package such as `prisma/config` can map under `baseUrl` into a folder that contains a marker.

The TypeScript adapter reads the directories past the gate too. An import into one is recorded under `of` in the facts, and a question asked of the import statement itself reads it the same way.

A chain's `constructedFrom(of)` matches a client made from the generated module, and `imported({ from: [of] })` matches a function a bare call imports from it. A method declared in one counts as declared by `of` for `declaredBy`.

The Prisma pack declares `of: "@prisma/client"`, with `schema.prisma` as the marker and the `output` of each `generator` block in the schema as the directories. The hey-api pack declares `of: "@hey-api/openapi-ts"`, with the two files the generator writes only into the client it copies in as markers.

The Python and Ruby adapters don't read the field yet.

### `discoveryInputs`

```typescript
discoveryInputs?: (files: readonly string[]) => string[]
```

`discoveryInputs` lists the files the pack reads that aren't walked source files. Their content feeds the same cache key the pack's configuration does. A run made after someone edits one reads the project again.

The AWS Lambda pack is the case this exists for: a SAM template declares which handlers exist, and the source files don't change when that template does. Rails declares `config/routes.rb` the same way.

Code a library's generator writes belongs here too. The Prisma pack lists the schema and the type files of the client `prisma generate` writes, whether the generator puts it in the project or in `node_modules/.prisma/client`. A run after `prisma generate` doesn't hand back summaries read against the old client.

A pack doesn't need to list a library it reads through `node_modules`. The TypeScript adapter adds the installed `package.json` of every library a pack's `requiresImport` gives. Installing another version of it misses the cache.

When `discoveryInputs` throws, the run goes on and caches without that pack's files in the key, and pack health lists the failure under the pack. Until the hook stops throwing, an edit to one of those files doesn't make the next run read the project again.

### `projectHelpers`

`projectHelpers` covers functions the project itself wrote around the library. suss reads them once across the whole project before it walks any file, and whatever the pack makes of them is used alongside its own patterns for the rest of the run.

`routeHelperIndex` is the shipped one. Express, Fastify and Hono use it to have suss work out what each of the project's route helpers registers, from the code itself.

A recognizer `declare` returns counts as the pack's own. Pack health counts its effects for the pack, and a throw from it goes on the pack's tally under `projectHelpers.invocationRecognizers`.

When `declare` itself throws, the pack doesn't get anything from the helpers, and pack health lists the failure under `projectHelpers.declare`.

### GraphQL clients

```typescript
graphqlClients?: Array<{
  importModule: string;
  importName: string;
  uriProperty: string;
  linkProperty?: string;
  fragmentRegistry?: {
    cacheProperty: string;
    cacheConstructor: { importModule: string; importName: string };
    registryProperty: string;
  };
}>;
graphqlClientBindings?: Record<string, string>;
graphqlOperationScopes?: Array<{ files: string[]; workspace: string }>;
graphqlUnboundClients?: "unchecked" | "pairWithAll";
```

`graphqlClients` says how a GraphQL library builds its client. With it, an operation summary can say which endpoint its calls go to. Each entry is a constructor imported from `importModule`, and `uriProperty` is the option whose value is the endpoint.

The adapter reads every construction in the project. When there's one distinct client, it writes that client on each operation summary. With two or more it doesn't pick one, unless a call passes its own client.

`linkProperty` is the option a client's transport goes in. `fragmentRegistry` says how the cache option installs a registry that fills in fragments at run time. The adapter records whether each construction configures one, leaves it out, or can't be read.

The other three fields come from the project's own config. Which service a client talks to depends on the deployment, and the library doesn't say.

| Field | What it says | Default |
|---|---|---|
| `graphqlClientBindings` | Which service each client talks to, keyed by the endpoint it was built with: the `uri` literal, or the expression as written. The value is a provider workspace or a schema file. | unset |
| `graphqlOperationScopes` | Which service the operations in a set of files talk to, for a frontend with two clients. The first entry whose globs match wins. | unset |
| `graphqlUnboundClients` | What happens to an operation that a binding or a scope doesn't tie to a service, when the project builds clients for more than one endpoint. `"unchecked"` lists it as not checked, and `"pairWithAll"` pairs it with every resolver that serves its fields, with a warning. | `"unchecked"` |

The Apollo client pack sets `graphqlClients`, and its `clients`, `operationScopes` and `unboundClients` options fill the other three. [Its README](https://github.com/nimbuscloud-ai/suss/blob/main/packages/client/apollo/README.md#which-service-an-operation-goes-to) shows the spellings it reads.

## Library internals

### `transparentWrappers`

```typescript
transparentWrappers?: Array<{ module: string; name: string; argument: number }>
```

`transparentWrappers` declares a library wrapper that returns the argument passed to it. For a factory inside the project the adapter works this out by reading the body. A library's body isn't there to read. The pack has to declare its wrapper.

| Field | What it does |
|---|---|
| `module` | The module that exports the wrapper. |
| `name` | The name the module exports it under. |
| `argument` | Which argument is the wrapped function. |

```ts
export const handler = wrapHandler(async (event) => { ... });
```

The declaration says which module exports the wrapper and under what name. A call matches however the project imports it: by name, renamed, or read off a namespace import under any name. AWS Lambda declares `wrapHandler` from `@sentry/aws-serverless`, and Hono declares `createRoute` from `@hono/zod-openapi`.

A Python pack takes the same field. A Ruby pack takes it too, but the Ruby adapter doesn't record which module a callee comes from yet. Until it does, a Ruby declaration doesn't match any call.

### `parameterSuppliers`

```typescript
parameterSuppliers?: Array<{ module: string; name: string }>
```

`parameterSuppliers` lists parameter decorators whose call is the value a dependency injection container passes in.

```ts
constructor(@InjectRepository(User) private repo: Repository<User>) {}
```

That parameter then reads as the call `InjectRepository(User)`. A recognizer can match `this.repo.find()` by the decorator the value came from. The TypeORM pack declares `InjectRepository`, `InjectDataSource` and `InjectEntityManager` from `@nestjs/typeorm`.

### `classBodies`

```typescript
classBodies?: Array<{
  in?: Inherits[];
  calls: Record<string, ClassBodyMeaning>;
  fields: { association?: { madeBy: ReceiverOrigin } };
}>
```

`classBodies` says what a library reads out of a class body: the calls written there outside every method, and the fields assigned from a call. The adapter states a fact for each one it matches. `in` limits the entry to classes whose ancestry reaches one of these bases, and to bodies that don't write a base class, such as a Ruby module.

Each name under `calls` declares one of three things:

| Meaning | What the call declares | Example |
|---|---|---|
| `association` | Instances reach another model under a name. The target is the class the call passes, as in `class_name: "Note"`. Without one, suss inflects the name, as `:comments` becomes `Comment`. | `has_many :comments` |
| `callback` | The class's own methods run on the library's events, narrowed by an argument such as `on: :create`. | `before_save :normalize` |
| `method` | A method defined from a function the call is handed, or from its block. | `scope :recent, -> { ... }` |

`fields.association` covers a field assigned from a call of a given origin, as SQLAlchemy's `relationship(...)` is. The ActiveRecord pack declares its associations, its callbacks and `scope` with the `classBody`, `association`, `callback` and `definesMethod` helpers from `@suss/recognize`.

The Python and Ruby adapters read it.

### `words`

```typescript
words?: {
  givesBackOne?: Array<{ base: string; method: string }>;
  givesBackOneOfArgument?: Array<{ base: string; method: string; argument: number }>;
  givesBackOneOfImport?: Array<{ module: string; name: string; argument: number }>;
  makesWhenCalled?: Array<{ module: string; name: string; makes: { module: string; name: string } }>;
}
```

`words` says what a library's own calls give back, for a language whose code doesn't declare return types. The shared rules read them. A method called on the result then reaches the one the project's class declares.

| Field | What it says | SQLAlchemy example |
|---|---|---|
| `givesBackOne` | `method`, called on a class whose ancestry reaches `base`, gives back one of that class. | `.first()` on a query over `User` |
| `givesBackOneOfArgument` | The same for a method handed the class at position `argument`. | `session.get(User, id)` |
| `givesBackOneOfImport` | The same for a function `module` exports. | `select(User)` |
| `makesWhenCalled` | Calling what this export returns makes one of `makes`. | what `sessionmaker(...)` returns makes a `Session` |

The SQLAlchemy and SQLModel packs declare these for their models and sessions.

### `environmentObjects` and `libraryEnvVars`

```typescript
environmentObjects?: string[];
libraryEnvVars?: Array<{ module: string; prefixes?: string[]; names?: string[] }>;
```

`environmentObjects` lists objects whose properties are the process environment, written as the dotted path the code uses (`"process.env"`). The adapter records a fact for each read from one of these objects whose index isn't a literal.

With that fact, suss can report the reads of a helper that takes a variable's name as a parameter at the calls that supplied the name. The Node pack declares it.

`libraryEnvVars` lists environment variables the library reads from inside `node_modules`, where suss doesn't look. Declaring them stops the checker from reporting a variable in a template as unused when the library reads it on every invocation. AWS Lambda declares the Powertools prefixes.

### `streamObjects`

```typescript
streamObjects?: string[];
```

`streamObjects` lists the process's output streams, written as the dotted path the code uses (`"process.stdout"`). The adapter follows each one into the helpers it's passed to. A write through a stream parameter then says which stream it goes to. The Node pack declares `process.stdout` and `process.stderr`.

## Contract reading

```typescript
contractReading?: {
  discovery: { importModule: string; importName: string; registrationChain: string[] };
  responseExtraction: { property: string };
  methodProperty: string;
  pathProperty: string;
  paramsExtraction?: { property: string };
  endpoint?: { from: "registrationArgument"; position: number };
}
```

With `contractReading`, a handler returning a status the contract never declares becomes a finding. It says where a framework's own declared responses live.

| Field | What it does | Default |
|---|---|---|
| `discovery` | How to find the contract object: the import and the call chain that builds it. | required |
| `responseExtraction` | The property on the contract object with the responses map on it. | required |
| `methodProperty`, `pathProperty` | The keys an endpoint states its method and path under. They're the library's own words. The pack supplies them. | required |
| `paramsExtraction` | The property with the endpoint's parameters. | unset |
| `endpoint` | Where the reader finds one endpoint's contract. | unset, which is the ts-rest arrangement |

```ts
const contract = c.router({
  getOrder: { method: "GET", path: "/orders/:id", responses: { 200: Order, 404: NotFound } },
});
```

Leave `endpoint` out and the ts-rest arrangement applies: one contract object contains every endpoint keyed by handler name, and the reader walks up from the handler to the enclosing router call.

Set it and the zod-openapi arrangement applies instead, where `app.openapi(route, handler)` passes the endpoint's own contract as the handler's sibling argument.
