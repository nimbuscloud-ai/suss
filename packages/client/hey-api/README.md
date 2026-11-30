# @suss/client-hey-api

Client pack for the clients [`@hey-api/openapi-ts`](https://heyapi.dev/) generates from an OpenAPI document. It reads the SDK the generator checked into the project, and never runs the generator.

## What this package is

`@suss/client-hey-api` exports a `PatternPack`. The generated SDK writes one function per operation, and each function calls the client with the operation's path template:

```ts
// src/client/sdk.gen.ts, as the generator writes it
export class ItemsService {
  public static readItem(options: Options<ReadItemData>) {
    return (options.client ?? client).get({ url: "/api/v1/items/{id}", ...options });
  }
}
```

`ItemsService.readItem` comes back as a client of `GET /api/v1/items/{id}`, so it pairs with the route that serves it. The code that calls `ItemsService.readItem` is not a client itself, the same as a caller of a wrapper whose path is written in the wrapper.

- **The SDK**: `get`, `put`, `post`, `delete`, `options`, `head`, `patch`, `trace` and `connect` on the client take one options object with the path template as `url`, and `request` takes the method there too. The client is one `createClient` made, from `@hey-api/client-fetch`, `@hey-api/client-axios`, `@hey-api/client-next`, `@hey-api/client-nuxt` or `@hey-api/client-ofetch`, or from the copy of a client that newer versions of the generator write into the project.
- **The older SDK**, which the generator writes with a `legacy/*` client: `request(OpenAPI, { method, url })`, the bare call of the generated `core/request` function.
- **The base URL**: the generated client is made with `createClient(createConfig({ baseUrl }))`, `baseURL` for the axios client, and the path goes after it. A client made with `createClient({ baseUrl })` reads the same way. The older SDK goes under the `BASE` of the generated `OpenAPI` config.
- **A base the application sets later**: `client.setConfig(...)`, or a write to `OpenAPI.BASE`, anywhere outside a test, points every relative call on that client wherever the deployment says. Such a call keeps the path the SDK states and is marked as having a part of its URL suss did not read, so the missing route check leaves it alone.
- **Failures**: a client made with `throwOnError: true` throws on a refused request, and one without it hands it back with `error` set, so a caller of the client that tests `if (error)` or `error !== undefined` tests that the status is outside 2xx. The older request function always throws. Each SDK function returns the response to its caller, so the coverage and contract checks do not ask it to handle a status. A function that returns a copy of a client's result with only `data` written over, `{ ...result, data }`, hands the response back the same way, since the clients build the result as a plain object.

## How the copied client is recognized

Newer versions of the generator copy the client runtime into the project beside the SDK, and the SDK imports it by a relative path, `from "./client"`. The pack declares `generatedModules` with `of: "@hey-api/openapi-ts"` and two markers, `utils.gen.ts` and `ApiRequestOptions.ts`. The generator writes the first only into the folders of the client it copies, and the second only into the older SDK's `core` folder. An import into a folder that contains one of them counts as an import of `@hey-api/openapi-ts`, so `createClient` and `request` from there are the generator's, and a project's own `createClient` elsewhere is not.

## Where it stops

- **The SDK the generator writes as classes holding the client**, `class Sdk extends HeyApiClient` with `this.client.get(...)`, is not read, because the client is a field set in the constructor.
- **A client the caller passes in**, `readItem({ client: other })`, is not followed. The SDK function is read on the client the generator made.
- **The copied runtime itself** is read as project code, so its functions still have summaries of their own. None of them is a client.
- **A copied client whose folder has neither marker**, such as an early bundle that named its files without `.gen`, is not recognized.

## Usage

```sh
suss extract --dir frontend -f hey-api -f react-query
```

`suss init` adds the pack when the project depends on `@hey-api/openapi-ts` or one of the client packages.

## Where it fits in suss

The pack declares its calls with `@suss/recognize`'s `httpRequests`, as two chains, one for each SDK. It has no analysis of its own.

## Coverage

![coverage](../../../.github/badges/coverage-hey-api.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).
