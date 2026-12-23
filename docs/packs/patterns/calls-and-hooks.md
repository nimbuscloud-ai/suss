---
title: Calls, recognizers and gates
description: Declared calls, custom recognizers, sub-units, import gates, library internals and framework contract reading in PatternPack.
---

# Calls, recognizers and gates

Declarations for calls a library offers, custom recognizers, scheduled sub-units, per-project gates, library internals and contract reading.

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

For a library that takes the host apart from the path, as Ruby's `Net::HTTP.get(host, path)` does, the pack writes `hostFirst` on a method's URL, and reads a builder's host and port with `reads: "host"` on `.baseUrl`. A client built from a contract, as ts-rest's `initClient` builds one, is a [`clientCall`](/packs/patterns/discovery#clientcall) pattern instead.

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

List every member that gives the body. suss compares only what the caller reads through those members with the body the route sends. When the call resolves to the body itself, a TypeScript pack writes `body: []`.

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

The Apollo client pack sets `graphqlClients`, and its `clients`, `operationScopes` and `unboundClients` options fill the other three. [Its README](https://github.com/nimbuscloud-ai/suss/blob/main/packages/client/apollo/README.md#options) shows the spellings it reads.

## Library internals

### `transparentWrappers`

```typescript
transparentWrappers?: Array<{
  module: string;
  name: string;
  argument: number;
  curried?: true;
}>
```

`transparentWrappers` declares a library wrapper that returns the argument passed to it. For a factory inside the project the adapter works this out by reading the body. A library's body isn't there to read. The pack has to declare its wrapper.

| Field | What it does |
|---|---|
| `module` | The module that exports the wrapper. |
| `name` | The name the module exports it under. |
| `argument` | Which argument is the wrapped function. |
| `curried` | The library returns the function that does the wrapping. `argument` is then a position in the second call. |

```ts
export const handler = wrapHandler(async (event) => { ... });
export default withMDX(options)(config); // curried
```

The declaration says which module exports the wrapper and under what name. A call matches however the project imports it: by name, renamed, or read off a namespace import under any name. AWS Lambda declares `wrapHandler` from `@sentry/aws-serverless`, and Hono declares `createRoute` from `@hono/zod-openapi`.

A Python pack takes the same field. A Ruby pack takes it too, but the Ruby adapter doesn't record which module a callee comes from yet. Until it does, a Ruby declaration doesn't match any call.

### `asyncRejections`

```typescript
asyncRejections?: {
  package: string;
  handledFrom: number;
  patchedBy?: string[];
  handedOnBy?: Array<{ module: string; name: string }>;
  continuationParam: number;
}
```

`asyncRejections` declares a framework that passes a handler's rejected promise to the error handlers only from some major version on. A throw in an async function leaves it as a rejected promise. Express 5 passes that to the error handlers, and Express 4 drops it.

| Field | What it does |
|---|---|
| `package` | The package whose declared version decides it. suss reads the range from the nearest package.json that lists it, through a `catalog:` entry where there is one. |
| `handledFrom` | The first major version that passes rejections on. |
| `patchedBy` | Modules whose side-effect import patches the framework to pass rejections on. In a workspace, an import patches only the package that makes it. |
| `handedOnBy` | Library wrappers that pass a rejection from the function they wrap to the error handlers. |
| `continuationParam` | The handler's parameter for the framework's continuation. A wrapper the project writes passes rejections on when it calls that parameter with the rejection. |

The Express pack declares `express-async-errors` as a patch and the default export of `express-async-handler` as a wrapper. A project's own wrapper counts when its returned function passes the rejection to `next`:

```ts
const catchAsync = (fn) => (req, res, next) => fn(req, res, next).catch(next);
```

On Express 4, a throw in an async route registered directly stays a throw with low confidence, and no error handler gets it. Where no package.json lists Express, the route gets the handler's outcomes with low confidence. So does a route in a wrapper suss can't see passing the rejection on, on either version, since the wrapper may catch it. Each low outcome says why. A `catch` that passes the error to `next(err)` reaches the handlers on either version.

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

### `suppressingCalls`

```typescript
suppressingCalls?: Array<{
  method: string;
  classes: string[] | "arguments";
  withoutReceiver?: boolean;
  runsBlock?: "always" | "sometimes";
  from?: { gem: string; version: string };
}>
```

`suppressingCalls` lists the calls that rescue some classes their block raises and don't raise them again. ActiveRecord's `transaction` is one:

```ruby
Ledger.transaction do
  raise ActiveRecord::Rollback if params[:dry_run]
end
render json: { result: "done" }
```

The `raise` stops at `transaction`, so no `rescue_from` gets it, and the `render` runs whether the block raised or not.

| Field | What it does |
|---|---|
| `method` | The method as a project writes it. The call matches on this name and a block written with it. |
| `classes` | The classes it rescues, by their full names, or `"arguments"` for a call that takes them as arguments. |
| `withoutReceiver` | Set for a call a project writes without a receiver. Without it, the call matches on any receiver. |
| `runsBlock` | How often the call runs its block: `"always"` once, the default, or `"sometimes"` once or not at all. For `"sometimes"` the code after the call also comes out on a path where the block didn't run, under a test such as `Ledger.find_or_create_by(name: name) runs its block`. |
| `from` | The gem version the entry applies from, compared on major and minor against the version in the project's `Gemfile.lock`. Before that version the call rescues nothing. |

A raise of another class leaves the block as before.

A call that settles to a method the project defines is read as that method, whatever its name. A project method counts as a suppressing call too when every place it runs its block is inside one, by `yield`, by calling the block parameter, or by handing the block on as `&block`, `&` or `...`. That composes, so a method that runs its block inside such a method counts as well.

When the project has no `Gemfile.lock`, or the lock doesn't list the gem, an entry with `from` may or may not apply. The raise still leaves the block, marked as one a handler may catch, and its outcome is low confidence with the reason:

```
suss couldn't read which version of activerecord the project locks, and only 7.2 and later stop ActiveRecord::Rollback raised in the block of find_or_create_by
```

The ActiveRecord pack lists `transaction`, `with_lock`, `with_transaction_returning_status`, `create_or_find_by` and `create_or_find_by!` with `ActiveRecord::Rollback`. It lists `find_or_create_by` and `find_or_create_by!` from `activerecord` 7.2, since before 7.2 they ran their block outside any transaction, and with `runsBlock: "sometimes"`, since they run it only when they create a record. The Ruby adapter lists ActiveSupport's `suppress(KeyError) { ... }` itself, with `classes: "arguments"`, since ActiveSupport reaches an app through other gems. Only the Ruby adapter reads it.

### `words`

```typescript
words?: {
  givesBackOne?: Array<{ base: string; method: string }>;
  givesBackOneOfArgument?: Array<{ base: string; method: string; argument: number }>;
  givesBackOneOfImport?: Array<{ module: string; name: string; argument: number }>;
  makesWhenCalled?: Array<{ module: string; name: string; makes: { module: string; name: string } }>;
  returnsReceiver?: string[];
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

`returnsReceiver` lists methods that return the object they're called on. The Fastify pack lists `withTypeProvider`, so suss knows that `Fastify().withTypeProvider()` is still the app. suss matches on the name alone, whatever the object is, so list only a name no other library is likely to use.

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
