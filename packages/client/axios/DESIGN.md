# Design of `@suss/client-axios`

The [README](./README.md) lists what this pack reads for axios callers.

## Import gating and stubbed client factories

By default, `axiosPack` sets `requiresImport: ["axios", ...]` so `@suss/adapter-typescript` skips parsing files whose import text never mentions `"axios"` or a stubbed factory package.

When a dependency stub adds a `factories` entry (`kind: performs-call`, `system: axios`), `isPathShapedSpecifier` checks whether `factory.module` starts with `.` or `/`. Bare package specifiers (`@acme/http`) stay in `requiresImport` and keep the fast text gate. Relative or root-anchored path specifiers disable `requiresImport` for the pack because each importing file spells a relative path differently; the adapter then walks every file in the run once (regardless of how many path-shaped factories are configured).

For direct calls without `.create(...)`, `madeFrom("axios", "axios")` requires a default import to be spelled `axios` (`allOf(spelled("axios"), imported({ from: ["axios"], named: ["default"] }))`), whereas `returnedBy("create", ...)` accepts any local alias (`import ax from "axios"; const api = ax.create(...)`) and follows the created instance across modules and barrel re-exports.

## Base URLs, global defaults, and response passthrough

- **Instance `baseURL`**: `.baseUrl({ at: 0, property: ["baseURL"], joins: "appended", defaults: ["defaults", "baseURL"] })` prepends the path portion of an instance's `baseURL` (stripping any scheme and host to match how `@suss/contract-openapi` prepends `servers[0].url` on providers, and ignoring `"/"` or dynamic runtime expressions).
- **`axios.defaults.baseURL` writes**: the TypeScript adapter tracks direct property writes ending in `defaults.baseURL` (`axios.defaults.baseURL = process.env.API_URL`) outside test files. When present, relative calls on bare `axios` or on instances without their own `baseURL` are marked with an unread URL part so missing-route checks don't treat deployment-routed paths as broken local URLs. Mutation via `Object.assign(axios.defaults, ...)` or an intermediate alias of `axios.defaults` isn't tracked.
- **Plain-object spread returns and `validateStatus`**: `CHAIN_RESPONSE` sets `plainObject: true` alongside `failureDelivery: "exception"`, `redirectOption: { name: "maxRedirects", handsBack: [0] }`, and `failureOption: { name: "validateStatus", handsBackWhenSet: true }`. Because axios responses are plain objects rather than `Response` class instances, returning `{ ...res, data: res.data.items }` preserves `res.status` and counts as handing the response to the caller. Setting `validateStatus` on a call or on `axios.create` to `null`, `false`, or a function that unconditionally returns `true` switches `failureDelivery` to `"response"`; any other `validateStatus` value keeps `failureDelivery: "exception"` and sets `failureDeliveryUncertain: true` so failures that may throw or return are not reported as errors on either side (and older readers still see `"exception"`).
