---
title: Terminals and inputs
description: Every TerminalMatch, TerminalExtraction and InputMappingPattern variant for reading handler outputs and parameters.
---

# Terminals and inputs

Patterns for recognizing what ends a path through a unit, extracting status codes and bodies, and mapping parameters to roles.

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
  thrownStatusFallback?: number;
  whenFrameworkResponds?: boolean;
  sentOnceReturned?: true;
  versions?: { library: string; versions: string };
}
```

| Field | What it does | Default |
|---|---|---|
| `kind` | What the terminal produces. An `exit` ends the process, and the status it extracts is the exit code. A `delegate` hands the request on, such as `NextResponse.next()` in a Next.js proxy. | required |
| `match` | Which code counts, as one of the variants below. | required |
| `extraction` | Where the status code and body come from. See [`TerminalExtraction`](#terminalextraction). | required |
| `inEveryUnit` | Reads the terminal in every unit, whichever pack found it. See [Process exit](#process-exit). | unset |
| `producesResponse` | On a throw terminal, says the framework turns the thrown status into the wire response. See [`throwExpression`](#throwexpression). | unset |
| `thrownStatusFields` | On a throw terminal, the fields of the thrown value the framework sends as the status when no handler of the app responds, tried in order. See [`throwExpression`](#throwexpression). | unset |
| `thrownStatusFallback` | On a throw terminal, the status the framework sends when the thrown value sets none of `thrownStatusFields`. | unset |
| `whenFrameworkResponds` | The framework sends this response. In a handler that sends its own, a path that ends here gets a response suss didn't read. See [`decoratedParams`](#decoratedparams). | unset |
| `sentOnceReturned` | On a call to a method of a parameter, says the call makes the response and the framework sends the one the handler returns, as with Hono's `return c.json(body)`. A `finally` that returns something else then replaces it. Without it, the call sends the response as it runs. | unset |
| `versions` | The versions of the library the terminal is right for, such as `{ library: "next", versions: ">=13.4.3 <17.0.0" }`. State it when another version sends a different status for the same call. suss doesn't compare it with the version a project uses. | unset |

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
  parameterPosition: number;   // or parameterRole: string
  parameterProperty?: string;
  methodChain: string[];
  passThroughMethods?: string[];
}
```

`parameterMethodCall` matches a method call on a particular parameter.

| Field | What it does | Default |
|---|---|---|
| `parameterPosition` | Which parameter is the response object, 1 for Express's `res`. | one of the two |
| `parameterRole` | Which parameter is the response object, by the role the input mapping gives it, `"response"` for Nest's `@Res()`. | one of the two |
| `parameterProperty` | A property of that parameter that is the response object, `"raw"` for Fastify's `reply.raw`. | unset |
| `methodChain` | The methods called in order. An empty chain matches any call. | required |
| `passThroughMethods` | Methods that return the response itself and don't change anything the terminal reads. They may appear anywhere in the chain. | unset |

```ts
res.status(201).json(order);   // position 1, chain ["status", "json"]
c.json(order, 201);            // position 0, chain ["json"]
```

With `set` in `passThroughMethods`, `res.set(h).status(201).json(b)` still matches `["status", "json"]`. Express, Fastify, Hono and Next.js use it. Express is the one that needs the pass-through list.

A Nest handler takes `@Res()` wherever it likes in its parameter list, so the NestJS pack gives `parameterRole` instead of a position. A handler with no parameter in that role skips the terminal.

Fastify's reply has Node's own response as `reply.raw`, so the Fastify pack reads `reply.raw.end(body)` at position 1 with `parameterProperty: "raw"`. A handler that passes `reply.raw` to a function in the project has that function read with the pattern moved to the parameter that takes it. One that passes `reply` has the function read with `raw` still under that parameter.

#### A function the handler hands the response to

When a handler passes its response object to a function in the project, suss reads that function with the handler's response terminals, moved to the parameter that takes the object:

```ts
function sendError(res: Response, status: number, message: string) {
  res.status(status).json({ error: message });
}

if (!req.query.id) { sendError(res, 400, "id"); return; }   // 400 when !req.query.id
```

The call can be a statement, awaited, returned or tested. A path on which the function sends ends the handler at the call, under the function's own conditions. A path on which it returns goes on in the handler. A function that only sets headers changes nothing.

The response can also go in an object, as in `sendError({ res, status: 400 })`. The function can take it out with `({ res })`, rename it with `({ res: out })`, or read `options.res`. A property that a spread written after it could replace isn't read.

suss follows these calls four functions deep. It can't follow a call:

- to a library function
- to a function value, such as a callback the function was given
- back into a function it is already reading
- more than four functions down

Each of those leaves a response suss didn't read on each path through the call that ends without a send. That response has the call's text as its status and no body, and the handler is read at low confidence. A path that calls the continuation, or passes it to a call, gets none, because the request goes on.

### `parameterArgumentCall`

```typescript
{
  type: "parameterArgumentCall";
  parameterPosition: number;   // or parameterRole: string
  parameterProperty?: string;
  callee:
    | { functionName: string; requiresImport: string[] }
    | { methodName: string };
}
```

`parameterArgumentCall` matches a call that passes the response object to a library function, which sends through it.

| Field | What it does | Default |
|---|---|---|
| `parameterPosition` | Which parameter is the response object, as in [`parameterMethodCall`](#parametermethodcall). | one of the two |
| `parameterRole` | The same parameter, by the role the input mapping gives it. | one of the two |
| `parameterProperty` | A property of that parameter that is the response object, as in [`parameterMethodCall`](#parametermethodcall). | unset |
| `callee` | The function and the modules it has to come from, or the method. | required |

```ts
await pipeline(createReadStream(path), res);   // functionName "pipeline", from "node:stream" or "stream"
createReadStream(path).pipe(res);              // methodName "pipe"
```

The response has the status written before the call, or `defaultStatusCode`. Its body is `unknown`, because suss doesn't read the stream. A function matches written as its name, `pipeline(...)`, or as a member of what it was imported as, `stream.pipeline(...)`. `requiresImport` also matches a sub-path of each module. `"stream"` covers `stream/promises`, and it doesn't cover `stream-json`, which is another package.

A callee in the project is read as [a function the handler hands the response to](#a-function-the-handler-hands-the-response-to) instead, and that includes a project class with its own `pipe` method. The Node runtime pack exports both calls, with `res.end(body)`, as `nodeResponseTerminals(address)`. Express and the Next.js pack's pages handlers use it at their response parameter, and Fastify uses it at `reply.raw`.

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

The throw stays a throw, and the app's own error handlers see it first. When no handler responds, the route sends the status. A helper's throw gets the status only on the routes of a framework that declares the fields, so in a run with both the Express and NestJS packs, a NestJS route calling the same helper doesn't send it.

Set `thrownStatusFallback` to the status the framework sends when the thrown value sets none of the fields. Express sends 500, so `throw new Error("broken")` on a route no handler covers sends 500. When suss can't read every value the thrown value may set a field to, as with `new HttpError(code)` for a `code` it can't follow, the fallback status has low confidence.

### `throwingCall`

```typescript
{
  type: "throwingCall";
  functionName: string;
  importedFrom: string[];
  errorClass?: string;
  otherStatusDoubt?: string;
}
```

`throwingCall` matches a call to a library function that throws instead of returning, such as `notFound()` from `next/navigation`. Its terminal has `kind: "throw"`, and the path ends at the call the way it ends at a `throw`.

| Field | What it does | Default |
|---|---|---|
| `functionName` | The function as the library exports it. | required |
| `importedFrom` | The modules it comes from, by prefix. | required |
| `errorClass` | JavaScript's own error class it throws. A `catch` that takes another class lets the error past. | unset, so any `catch` that tests a class may take it |
| `otherStatusDoubt` | Why the framework may send another status, such as a setting the pack doesn't read. The response has low confidence with this reason. | unset |

```ts
import { notFound as missing } from "next/navigation";

if (!order) { missing(); }           // 404, and nothing after it runs
if (!order) { return missing(); }    // the same, with one outcome
```

The status goes in `extraction.defaultStatusCode`. The call can use another name for the import, a member of the whole module or a project file that re-exports the function. Next.js declares its patterns with `inEveryUnit: true`, because a helper a route calls can throw too. A pattern for the same function among a unit's own terminals replaces the one every unit gets, and that's how a server action's `redirect()` has no status.

A call written inside an expression, as in `order ?? notFound()`, adds its outcome and leaves the rest of the path without the condition.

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

### `returnedDecision`

`returnedDecision` matches a return whose value decides whether the request goes on, as in a NestJS guard:

```ts
canActivate(context: ExecutionContext) {
  return context.switchToHttp().getRequest().user?.role === "admin";
}
```

This return gives two outputs, a `delegate` when the test is true and a 403 when it isn't. A value that always comes out the same way gives one of them. When suss can't read the value, it gives both, with the 403 at low confidence.

Packs don't declare this one either. The adapter builds it from `returnDecides` on a [wrapper's `method`](/packs/patterns/discovery#what-method-says).

## `TerminalExtraction`

```typescript
{
  statusCode?:
    | { from: "property"; name: string }
    | { from: "argument"; position: number; minArgs?: number }
    | { from: "argumentProperty"; position: number; name: string }
    | {
        from: "constructor";
        codes: Record<string, number>;
        statusArgument?: Record<string, number>;
        statusConstants?: { modules: string[]; values: Record<string, number> }[];
      }
    | { from: "argumentConstructor"; position: number; codes: Record<string, number> };
  body?:
    | { from: "property"; name: string; unwrapJsonStringify?: boolean }
    | { from: "argument"; position: number; minArgs?: number };
  defaultStatusCode?: number;
  sendsWrittenStatus?: boolean;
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
| `sendsWrittenStatus` | the status the handler set before the call, from the pack's [`statusWrites`](#statuswrites) | `res.status(404);` then `res.json()` sends 404 |

`minArgs` handles an overloaded signature where the same position means different things depending on arity. Express's `res.redirect(url)` has the URL at position 0 and `res.redirect(301, url)` has the status there. `minArgs: 2` extracts from position 0 only when the call has at least two arguments.

`from: "constructor"` maps constructor names to status codes, for error libraries that encode the code in the exception type. Resolution tries the full text first and then the last dot-segment. `throw new HttpError.NotFound()` looks up `codes["HttpError.NotFound"]`, then `codes["NotFound"]`.

That lets a pack write `{ NotFound: 404 }` once and cover both `NotFoundError` and `createError.NotFound`. `statusArgument` is for a class that takes its status as an argument, by the argument's position: with `{ HttpException: 1 }`, `new HttpException(body, 403)` sends 403. `statusConstants` lists the library's own constants for one, for when the library isn't installed.

`argumentConstructor` is the same thing one level in, reading the class off the argument at `position`. Both sources apply only to a `throwExpression` match, and return null anywhere else.

`unwrapJsonStringify` unwraps a `JSON.stringify(x)` initializer back to the type of `x`. That covers the Lambda-proxy convention, where `body` contains the serialized payload instead of the payload itself. It's off by default.

`defaultStatusCode` covers a call that doesn't take a status. Hono's `c.json(body)` sends 200 and `c.redirect(url)` sends 302. Both terminals declare it. On a `kind: "response"` `returnStatement` terminal it's how Fastify maps `return user` to a 200.

`sendsWrittenStatus` is for a call that sends whatever status the handler set before it. Express's `res.json(body)` after `res.status(404);` sends 404, and sends its default of 200 on a path that set none. A call with a status of its own keeps it, such as `res.status(201).json(body)` or `res.redirect(url)`.

A route's own status, such as Nest's 201 for a POST, is set before the handler runs. It replaces the default only on a terminal with `sendsWrittenStatus`. In a Nest POST, `res.json(body)` sends 201 and `res.redirect(url)` still sends 302.
## `statusWrites`

```typescript
statusWrites?: Array<
  | {
      type: "parameterMethodCall";
      parameterPosition: number;   // or parameterRole: string
      parameterProperty?: string;
      method: string;
      statusArgument: number;
      passThroughMethods?: string[];
    }
  | { type: "parameterPropertyWrite"; parameterPosition: number; property: string }
>;
```

A pack lists the statements that set the status on the response before it's sent. A terminal with `sendsWrittenStatus` sends the last status set on its path.

| Field | What it does | Default |
|---|---|---|
| `parameterPosition` | Which parameter is the response object. | one of the two |
| `parameterRole` | Which parameter is the response object, by its role, as in [`parameterMethodCall`](#parametermethodcall). | one of the two |
| `parameterProperty` | A property of that parameter that is the response object, as in [`parameterMethodCall`](#parametermethodcall). | unset |
| `method` | On `parameterMethodCall`, the method that sets the status. | required |
| `statusArgument` | On `parameterMethodCall`, the argument the status is in. | required |
| `passThroughMethods` | On `parameterMethodCall`, methods ahead of it that return the response itself, as in [`parameterMethodCall`](#parametermethodcall). | unset |
| `property` | On `parameterPropertyWrite`, the property an assignment sets. | required |

```ts
res.status(404);        // parameterMethodCall, position 1, method "status", statusArgument 0
res.writeHead(404, h);  // parameterMethodCall, method "writeHead", statusArgument 0
res.statusCode = 404;   // parameterPropertyWrite, property "statusCode"
res.send("missing");    // a terminal with sendsWrittenStatus sends 404
```

A write in one arm of an `if` gives the response after it one transition per arm. A status written as a choice gives one transition per arm of the choice, and one suss can't settle is `dynamic` with its source text. Express, Fastify, Next.js pages and Hono declare their spellings.

A terminal sends the last status written on its path, whichever pattern wrote it. That matches Fastify, which keeps one status for the reply and `reply.raw`. `reply.code(201)` sets `reply.raw.statusCode`, and `reply.send()` sends `reply.raw.statusCode`, so a write on either counts for a send on either.

A write that passes only the status isn't listed as an effect, since the response has its status. One that passes more, like the headers in `res.writeHead(404, h)`, stays an effect for the rest.

Python and Ruby packs have a `statusWrites` field of their own. A Python pack lists the attributes that set a status, such as `status_code`, and the classes the framework injects into a route. A Ruby pack lists each setter as a receiver and an attribute, such as `response.status =`.

## `unreadSends`

```typescript
unreadSends?: Array<{
  match:
    | { type: "parameterReturn"; parameterPosition: number }
    | { type: "parameterAwait"; parameterPosition: number }
    | { type: "parameterMethodCall"; parameterPosition: number; method: string }
    | { type: "parameterPropertyWrite"; parameterPosition: number; property: string };
}>;
```

A pack lists the statements that tell the framework the response goes out somewhere else, so the framework sends nothing for the handler's return. Each match takes `parameterRole` in place of the position, and `parameterProperty`, as in [`parameterMethodCall`](#parametermethodcall).

| `type` | Matches | Fastify's spelling |
|---|---|---|
| `parameterReturn` | a return of the response object, awaited or not | `return reply`, `return await reply` |
| `parameterAwait` | the response object awaited as a statement of its own | `await reply;` |
| `parameterMethodCall` | a call of `method` on the response object | `reply.hijack()` |
| `parameterPropertyWrite` | an assignment to `property` | `reply.sent = true` |

```ts
app.get("/report", async (request, reply) => {
  if (!request.user) {
    reply.code(401).send({ error: "auth" });
    return reply;          // adds nothing: the path sent a 401
  }
  readFile(path, (err, data) => reply.send(data));
  return reply;            // adds nothing: the callback sends a 200
});
```

On a path that sent before it, such a statement adds nothing. A `return reply` there isn't read as a 200 with `reply` as its body, which is how the `returnStatement` terminal would read it.

On a path that sent nothing, it leaves a response suss didn't read, the same as [a function suss can't follow](#a-function-the-handler-hands-the-response-to). That response's status is the text of the last call that handed the response object on, or else the statement's own text (`reply` for `return reply`). The handler is read at low confidence.

`reply.hijack()` followed by `reply.raw.end("done")` is a send through `reply.raw`, so it reads as a 200.

suss reads a value returned after `reply.hijack()` as a 200, though Fastify sends nothing for it.

## `platforms`

```typescript
platforms?: Array<{
  dependency: string;
  terminals: TerminalPattern[];
  statusWrites?: StatusWritePattern[];
}>;
```

Some frameworks run on another library and hand a handler that library's response object. Nest runs on Express by default, or on Fastify when the app installs `@nestjs/platform-fastify`, and `@Res()` gives the handler Express's `res` or Fastify's `reply`. A pack lists each library with the terminals and status writes its response object takes. The first entry is the default.

| Field | What it does | Default |
|---|---|---|
| `dependency` | The package a project's manifest lists to run on this library. | required |
| `terminals` | What a handler sends through that library's response object. | required |
| `statusWrites` | The statements that set its status ahead of the response. | unset |

suss reads a unit with the terminals and status writes of one entry, as though the pack had declared them itself. The nearest package.json at or above the project that lists any entry's `dependency` decides which one.

When that file lists two of them, or no package.json lists any, suss reads the first entry. A handler that takes the response object then comes out at low confidence, with the reason.

The NestJS pack imports its two entries from the Express and Fastify packs, so they read `res` and `reply` the same way under Nest as they do on their own.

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
{
  type: "decoratedParams";
  decoratorRoleMap: Record<string, string>;
  defaultRole?: string;
  takesResponse?: { roles: string[]; unlessOption?: string };
}
```

`decoratedParams` takes roles from parameter decorators.

| Field | What it does | Default |
|---|---|---|
| `decoratorRoleMap` | Each decorator's name, and the role it gives the parameter. | required |
| `defaultRole` | The role of a parameter whose decorators aren't in the map. | unset (the parameter is skipped) |
| `takesResponse` | The roles whose parameter takes the response over from the framework, and the decorator option that hands it back. | unset |

```ts
user(@Args("id") id: string, @Parent() parent: User) { ... }
// two inputs, with the roles "args" and "parent"
```

The adapter looks each of a parameter's decorators up in the map and takes the first that is there. Skipping an undecorated parameter keeps an injected service out of the inputs.

The NestJS packs use it, GraphQL with `{ Args: "args", Parent: "parent", Context: "context", Info: "info" }`. Decorators are matched by name alone. Two frameworks declaring `@Args` both map.

Nest sends what a handler returns unless the handler takes `@Res()` or `@Next()`. The REST pack says so with `takesResponse: { roles: ["response", "next"], unlessOption: "passthrough" }`. In a handler with either parameter, suss reads what the handler sends through the response object, and a terminal marked `whenFrameworkResponds` no longer sends the route's status.

A path that ends at one of those terminals without a send suss read still ends there. The handler may have handed the response object to code suss can't follow. The path gets a response with an unresolved status and no body. The status is the text of the last call that handed the response on, or the parameter's name when there was none. The path keeps its effects, and the handler is read at low confidence.

A send under a test in the same statement, as in `found && res.json(found)` or one arm of a ternary, counts only on the paths where it runs. A send in a callback the handler passes on counts as the handler's own, as it does in Express. When a path can skip its sends in more than eight ways, it keeps the unread response once, under an opaque condition saying none of them ran.

```ts
create(@Res() res: Response) { res.status(202).json(job); }          // 202, from the call
show(@Res({ passthrough: true }) res: Response) { return order; }    // the route's status, from the return
async download(@Res() res: Response) { await this.files.send(res); } // status `this.files.send(res)`, unresolved, when suss can't follow it
forgotten(@Res() res: Response) { return order; }                      // status `res`, unresolved
```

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
