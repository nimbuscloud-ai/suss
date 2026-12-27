---
title: Pack patterns
description: Every pattern type a pack can use, the code each one matches, and the shipped pack that uses it.
---

# Pack patterns

A pack is a `PatternPack` object, and each field on it takes one of the pattern types below. [How packs work](/packs/what-a-pack-is) explains how a run loads a pack, and [Write a pack](/packs/write-a-pack) builds a framework pack from start to finish. For a library your code calls (a database, HTTP client, queue or runtime helper), start with [Build a pack with `@suss/recognize`](/packs/recognize/).

## Every pattern type

`discovery` finds the units a framework defines. Each entry is a [`DiscoveryPattern`](/packs/patterns/discovery#discoverymatch-variants) whose `match` is one of these:

| Type | What it reads |
|---|---|
| [`registrationCall`](/packs/patterns/discovery#registrationcall) | a handler registered through a call chain that starts from an import, `app.get(path, handler)` |
| [`registrationLoop`](/packs/patterns/discovery#registrationloop) | routes registered in a loop over an array of route specs |
| [`registrationTemplate`](/packs/patterns/discovery#registrationtemplate) | a call to a project's own helper that registers several routes |
| [`fileConvention`](/packs/patterns/discovery#fileconvention) | a unit picked out by where its file is and what it exports |
| [`decoratedRoute`](/packs/patterns/discovery#decoratedroute) | a route handler written as a decorated method on a decorated class |
| [`routeTable`](/packs/patterns/discovery#routetable) | the routes a table in one file declares, such as a client-side router's JSX |
| [`namedExport`](/packs/patterns/discovery#namedexport) | a unit found by its exported name |
| [`manifest`](/packs/patterns/discovery#manifest) | the functions a deploy manifest says the platform calls |
| [`subclassOf`](/packs/patterns/discovery#subclassof) | the methods of a class that extends a library's base |
| [`marked`](/packs/patterns/discovery#marked) | a function under a directive such as `"use server"` |
| [`registeredFunction`](/packs/patterns/discovery#registeredfunction) | a function a call hands to a library, `createRoot(el).render(<App />)` |
| [`decorated`](/packs/patterns/discovery#decorated) | a function under a decorator a library object offers, `@app.middleware("http")` |
| [`callbackArgument`](/packs/patterns/discovery#callbackargument) | a function handed to a library call or construction, which the library runs later |
| [`entryObject`](/packs/patterns/discovery#entryobject) | a module whose entry export says which unit it is about, such as a Storybook file |
| [`decoratedMethod`](/packs/patterns/discovery#decoratedmethod) | a GraphQL resolver written as a decorated method |
| [`resolverMap`](/packs/patterns/discovery#resolvermap) | the resolver map a code-first GraphQL server is configured with |
| [`graphqlHookCall`](/packs/patterns/discovery#graphqlhookcall) | a GraphQL hook call on the consumer side, `useQuery(GET_USER)` |
| [`graphqlImperativeCall`](/packs/patterns/discovery#graphqlimperativecall) | a GraphQL call that passes its document on an options property, `client.query({ query })` |
| [`clientCall`](/packs/patterns/discovery#clientcall) | a call on a client built from a contract, as ts-rest builds one |
| [`packageExports`](/packs/patterns/discovery#packageexports) | a package's public exports, the provider side of a function-call boundary |
| [`packageImport`](/packs/patterns/discovery#packageimport) | the calls into those exports from another package |
| [`testCases`](/packs/patterns/discovery#testcases) | test cases, the way a runner collects them |

A discovery pattern also says where a route's method and path come from, how a router is mounted, and what runs around a handler:

| Field | What it reads |
|---|---|
| [`bindingExtraction`](/packs/patterns/discovery#bindingextraction) | the HTTP method and path of a route |
| [`binding`](/packs/patterns/discovery#binding) | the channel of a queue boundary |
| [`mount`](/packs/patterns/discovery#mount) | a router mounted under a prefix |
| [`wraps`](/packs/patterns/discovery#wraps) | middleware, error handlers and validation hooks |

`terminals` describes what ends a path through a unit. Each entry is a [`TerminalPattern`](/packs/patterns/terminals-and-inputs#terminalmatch-variants) whose `match` is one of these:

| Type | What it reads |
|---|---|
| [`returnShape`](/packs/patterns/terminals-and-inputs#returnshape) | a return of an object literal that has the listed properties |
| [`returnStatement`](/packs/patterns/terminals-and-inputs#returnstatement) | any return |
| [`parameterMethodCall`](/packs/patterns/terminals-and-inputs#parametermethodcall) | a method call on a parameter, `res.status(201).json(order)` |
| [`throwExpression`](/packs/patterns/terminals-and-inputs#throwexpression) | a `throw` |
| [`functionCall`](/packs/patterns/terminals-and-inputs#functioncall) | a call to a named function, `json(user)` or `process.exit(1)` |
| [`jsxReturn`](/packs/patterns/terminals-and-inputs#jsxreturn) | a return of a JSX element |
| [`functionFallthrough`](/packs/patterns/terminals-and-inputs#functionfallthrough) | the end of a body that neither returns nor throws |
| [`parameterCall`](/packs/patterns/terminals-and-inputs#parametercall) | a call to a parameter, `next()`, which the adapter builds from `wraps` |
| [`returnedDecision`](/packs/patterns/terminals-and-inputs#returneddecision) | a return that lets a request go on or turns it away, which the adapter builds from `returnDecides` |
| [`TerminalExtraction`](/packs/patterns/terminals-and-inputs#terminalextraction) | the status code and body a terminal produces |

`inputMapping` says how a unit's arguments arrive:

| Type | What it reads |
|---|---|
| [`positionalParams`](/packs/patterns/terminals-and-inputs#positionalparams) | fixed roles by parameter position |
| [`objectParam`](/packs/patterns/terminals-and-inputs#objectparam) | one object parameter whose properties are the inputs |
| [`componentProps`](/packs/patterns/terminals-and-inputs#componentprops) | component props, under whatever names the author wrote |
| [`decoratedParams`](/packs/patterns/terminals-and-inputs#decoratedparams) | roles from parameter decorators |
| [`allPositional`](/packs/patterns/terminals-and-inputs#allpositional) | every parameter, with its own name as its role |

The rest of the pack's fields:

| Field | What it reads |
|---|---|
| [`protocol`](#protocol) | the transport class the boundary crosses |
| [`servedBeside`](#servedbeside) | what a framework serves besides its routes |
| `registersUnread` | the app methods that add routes or handlers in a way the pack doesn't read yet, such as Fastify's `setErrorHandler`. suss lists each call to one under `Not read` |
| `plugins` | the app method that registers a plugin, a function the framework calls with an app of its own, such as Fastify's `register`. suss reads the routes in the plugin and puts its prefix in front of them. A call whose plugin suss can't follow is listed under `Not read` when `registersUnread` has the method too |
| [`requestSpelling`](#requestspelling) | where a REST handler reads each part of the request |
| [`requestMethod`](#requestmethod) | where a REST handler reads which method the request used |
| [`requestRoute`](#requestroute) | where a handler that several routes share reads which one matched |
| [Declared calls](/packs/patterns/calls-and-hooks#declared-calls) | the calls a library offers: queries, sends, requests and callbacks |
| [`responseSemantics`, `failureDelivery`](/packs/patterns/calls-and-hooks#responsesemantics-and-failuredelivery) | what a client's response members mean, and how it hands back a refusal |
| [`invocationRecognizers`, `accessRecognizers`](/packs/patterns/calls-and-hooks#recognizers) | a call or a property access that a builder doesn't describe |
| [`subUnits`](/packs/patterns/calls-and-hooks#sub-units) | units the runtime schedules from a parent's body |
| [`exitCodeWrites`](/packs/patterns/terminals-and-inputs#process-exit) | where a program sets its exit code |
| [`statusWrites`](/packs/patterns/terminals-and-inputs#statuswrites) | where a handler sets the status before it sends the response, `res.status(404);` |
| [`unreadSends`](/packs/patterns/terminals-and-inputs#unreadsends) | where a handler says the response goes out somewhere else, `return reply` |
| [`platforms`](/packs/patterns/terminals-and-inputs#platforms) | the libraries a framework runs on, and what a handler sends through each one's response object |
| [`argumentParsers`](/packs/patterns/terminals-and-inputs#argumentparsers) | the flags a command-line parser declares |
| [`requiresImport`](/packs/patterns/calls-and-hooks#requiresimport) | which files the pack applies to |
| [`generatedModules`](/packs/patterns/calls-and-hooks#generatedmodules) | a library module a code generator copied into the project |
| [`discoveryInputs`](/packs/patterns/calls-and-hooks#discoveryinputs) | files outside the source that the pack reads |
| [`projectHelpers`](/packs/patterns/calls-and-hooks#projecthelpers) | functions the project wrote around the library |
| [`graphqlClients` and the client bindings](/packs/patterns/calls-and-hooks#graphql-clients) | which service a GraphQL operation goes to |
| [`libraryWrappers`](/packs/patterns/discovery#librarywrappers) | the statuses a library's own guards, pipes and middleware send |
| [`transparentWrappers`](/packs/patterns/calls-and-hooks#transparentwrappers) | a library wrapper that returns the function it was given |
| [`asyncRejections`](/packs/patterns/calls-and-hooks#asyncrejections) | which framework versions pass an async handler's rejection to the error handlers |
| [`parameterSuppliers`](/packs/patterns/calls-and-hooks#parametersuppliers) | a parameter decorator whose call is the injected value |
| [`classBodies`](/packs/patterns/calls-and-hooks#classbodies) | what a library reads out of a class body, such as an ORM's associations |
| [`words`](/packs/patterns/calls-and-hooks#words) | what a library's own calls give back, in a language without declared return types |
| [`environmentObjects`, `libraryEnvVars`](/packs/patterns/calls-and-hooks#environmentobjects-and-libraryenvvars) | environment reads the code doesn't spell out |
| [`streamObjects`](/packs/patterns/calls-and-hooks#streamobjects) | the process's output streams |
| [`contractReading`](/packs/patterns/calls-and-hooks#contract-reading) | a framework's own declared responses |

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
  requestMethod?: string[][];
  requestRoute?: RequestRouteReads;
  servedBeside?: ServedBesideDeclaration;
  registersUnread?: readonly string[];
  plugins?: PluginRegistration;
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
  libraryWrappers?: LibraryWrapper[];
  asyncRejections?: AsyncRejections;
  parameterSuppliers?: Array<{ module: string; name: string }>;
  environmentObjects?: string[];
  streamObjects?: string[];
  exitCodeWrites?: string[];
  statusWrites?: StatusWritePattern[];
  unreadSends?: UnreadSendPattern[];
  platforms?: PlatformPatterns[];
  argumentParsers?: ArgumentParser[];
  libraryEnvVars?: Array<{ module: string; prefixes?: string[]; names?: string[] }>;
  discoveryInputs?: (files: readonly string[]) => string[];
  declarations?: PackDeclarations;
  // The Apollo client pack also sets the graphqlClient* fields.
}
```

`pack()` from `@suss/recognize` builds the whole object for a pack that only declares calls. A pack that also discovers units writes the object itself, and fills the recognizer fields from its declarations.

A TypeScript pack is a `PatternPack`. A Python pack is a `PythonPack` and a Ruby pack a `RubyPack`, each with its own route and job patterns.

All three take the same declarations from `@suss/recognize` for the calls a library offers, such as a store's queries, a client's requests or a callback the library runs later. Every adapter runs those declarations the same way, and [Declared calls](/packs/patterns/calls-and-hooks#declared-calls) shows how they are written. The discovery patterns that say they are read through the module ops, `testCases` and `routeTable` are declared the same way in every language.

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
    wrappers: [
      {
        module: "@sentry/nextjs",
        name: "withSentryConfig",
        argument: 0,
        versions: { library: "@sentry/nextjs", versions: ">=8.0.0 <11.0.0" },
        serves: [[{ argument: 1, option: "tunnelRoute" }]],
      },
    ],
  },
  middleware: {
    files: ["middleware.ts"],
    export: "config",
    property: "matcher",
    rewriteCalls: ["NextResponse.rewrite"],
  },
  servingCalls: [{ module: "express", names: ["static"], by: "static" }],
  patternSyntax: "pathToRegexp",
  otherMethods: {
    headOnGet: { library: "next", versions: ">=13.2.0 <17.0.0" },
  },
}
```

| Field | What it says | Default |
|---|---|---|
| `pages` | The files the framework serves a page from, each read for its path the way a route file is. `suffixed` marks a page served with text after its last segment, as `/sitemap.xml` is for `app/sitemap.ts`. | unset |
| `staticDirectories` | The directories whose files are served at their own path. | unset |
| `config` | Which config file to read (`files`), the keys whose function returns rules with a `source` (`rules`), and the keys suss doesn't read (`unread`), any of which makes every path uncertain. | unset |
| `config.wrappers` | The library functions a config is passed through, as `export default withSentryConfig(config)` does. `argument` is the config, and `serves` lists the paths the function adds, each in pieces of text and options. `whenUnset` is what an option comes to when the caller leaves it out. `plugins` is the argument with a list of other wrappers. List them in `transparentWrappers` too. | unset, and such a function gives a missing route low confidence |
| `middleware` | Which file exports a matcher for the function that runs in front of the routes. A file without a matcher covers every path. When the pack also reads the function (`runsInFrontOf`), the file covers its paths only if the function may serve a request. | unset |
| `middleware.rewriteCalls` | The calls the function hands a request on to another path with, such as `NextResponse.rewrite`. A function that makes one may serve any path it runs for. | none |
| `servingCalls` | The library functions whose result serves requests when the pack's mount method is handed it. A mount of anything else the pack can't follow covers its prefix. `methods` lists the ones it responds to, as `cors()` responds to OPTIONS. | unset |
| `packages` | What a package adds when the app is handed something from it: `"nothing"` for one without a path of its own, such as a body parser, `"routes"` for one whose paths suss can't read, or an object for one that serves a single path (`under`), which an option of the plugin may set (`option`). | unset, and a missing route has low confidence beside a package that isn't listed |
| `otherMethods` | The methods that get a response at a route's path though the route doesn't list them. `headOnGet` is for a framework that serves HEAD with the GET handler, and `optionsOnRoutes` for one that responds to OPTIONS itself. Each says which versions of the library do it. | unset, so a call with either method is reported |
| `patternSyntax` | How `config` and `middleware` write a path. | `"routePath"`, the pack's own route syntax |
| `inert` | The methods and attributes of an app or a router that can't serve a request, such as Express's `listen` or `locals`. Any other method the pack doesn't register with may serve any path. | unset |
| `runners` | Library calls that are handed an app and serve it as it is, such as `http.createServer(app)`. An app handed to any other library call may serve any path. | unset |

The Next.js, Express, Fastify and Rails packs state this. The adapter writes what it found on every route the pack recognized, under `metadata.servedBeside`.

In TypeScript, a call on the app or a router that gives no route is on that list too, such as `app[method]("/notes", handler)`. The entry covers the path and the methods that suss could read, and a missing route it covers isn't reported.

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

### `requestMethod`

```typescript
requestMethod?: string[][];
```

One handler can serve every method at a path and test the method itself, as a Next.js API route does:

```ts
export default function handler(req, res) {
  if (req.method === "POST") {
    return res.status(201).json({ id: 1 });
  }
  return res.status(200).json({ orders: [] });
}
```

`requestMethod` says where a handler reads the method: the parameter's role, then the path below it. The Next.js pack states `[["request", "method"]]`. `check` then compares a GET client with the 200 and leaves the 201 out. List each place when a framework has several, as Lambda does for its two event formats.

A Rails action usually asks a question instead, `request.post?`. A `RubyPack` lists each question in `requestMethodTests`, with the method that makes it true:

```typescript
requestMethodTests: [{ path: ["request", "post?"], method: "POST" }],
```

The Next.js, Express, Fastify, Hono, NestJS, Lambda, FastAPI, flask-restx and Rails packs state `requestMethod`.

### `requestRoute`

```typescript
requestRoute?: {
  key?: string[][];
  template?: string[][];
  path?: string[][];
};
```

Several routes can share one handler, which then tests the route that matched. A Lambda with an event for each route does this:

```ts
export const handler = async (event) => {
  if (event.routeKey === "POST /orders") {
    return { statusCode: 201, body: "{}" };
  }
  return { statusCode: 200, body: JSON.stringify({ id: event.pathParameters.id }) };
};
```

Each field lists the places a handler can read one text, in the same words as `requestMethod`:

| Field | The text there | Lambda reads it at |
|---|---|---|
| `key` | the route's method and path, `GET /orders/{id}` | `event.routeKey` |
| `template` | the route's path as it's declared, `/orders/{id}` | `event.resource` |
| `path` | the path the request used, `/orders/7` | `event.path`, `event.rawPath` |

`check` compares a client of `GET /orders/{id}` with the 200 and leaves the 201 out. A test on `path` can stay undecided. `/orders/7` may or may not be the request's path, so suss keeps both responses.
