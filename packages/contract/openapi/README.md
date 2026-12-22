# @suss/contract-openapi

Contract reader for [OpenAPI 3.x](https://spec.openapis.org/oas/latest.html) and Swagger 2.0 documents (YAML or JSON, local files or `http(s)` URLs).

```sh
suss contract --from openapi openapi.yaml -o summaries/openapi.json
suss extract -f fetch -o summaries/client.json
suss check --dir summaries/
```

```yaml
openapi: 3.1.0
info:
  title: Orders API
  version: 1.0.0
servers:
  - url: https://api.example.com/v1
paths:
  /orders/{id}/refund:
    post:
      operationId: refundOrder
      responses:
        "201":
          description: Refunded
          content:
            application/json:
              schema:
                $ref: "./schemas/order.yaml#/Order"
        "4XX":
          description: Client error
```

## What suss reads

| You write | suss records |
|---|---|
| HTTP operations under `paths.<path>.<method>` (with `servers[0].url` pathname or Swagger 2.0 `basePath`) | one HTTP route summary per operation (named by `operationId` or `<METHOD> <path>`), prepending the server path prefix |
| numeric response keys (`"200"`, `"404"`), range keys (`"1XX"` through `"5XX"`), and `default` | response branches for each declared status, status range (satisfied when a client handles at least one code in the range), and `default` catch-all |
| `content.<media-type>.schema` (preferring JSON media types) or Swagger 2.0 `response.schema` | response body fields, types, enums, `const`, `oneOf` / `anyOf` (narrowing variants listed in `discriminator.mapping`), `allOf` object merges, and `additionalProperties` dictionaries |
| `path`, `query`, `header`, and `cookie` parameters (merging path-item and operation parameters) plus `requestBody` or Swagger 2.0 `body` / `formData` | typed request inputs (`readOnly` fields become optional on requests, and `writeOnly` fields become optional on responses) |
| `nullable: true` (3.0), `"null"` in `type` (3.1), or `x-nullable: true` (2.0) | nullable field shapes, leaving nullability open where the spec version can't state it (bare `$ref` in 3.0 or 2.0 schemas without `x-nullable`) |
| local and multi-file `$ref` pointers on path items, operations, parameters, request bodies, responses, and schemas | resolves relative file `$ref` chains across split specs with cycle detection on recursive schemas, reporting broken local refs on stderr |

Generated summaries pair against both HTTP clients (`-f fetch`, `-f axios`) and HTTP servers (`-f hono`, `-f express`, `-f rails`, `-f fastapi`) in `suss check`, and answer `suss ask 'what calls POST /v1/orders/{id}/refund'`.

## Options

On the CLI, `suss contract --from openapi <spec>` accepts `-o <file>` and `--allow-empty`. From Node, `openApiFileToSummaries(path, { source?, projectRoot?, warnings? })` and `openApiToSummaries(spec, { source? })` accept an optional `source` label, `projectRoot` for relative labels, and a `warnings` array to collect broken `$ref` messages instead of printing them to stderr.

## What it can't read

- Remote `$ref` URLs (`https://...`) inside a document aren't fetched over the network and remain unresolved.
- Response `headers`, `links`, `callbacks`, `webhooks`, and `security` schemes (which don't synthesize 401 or 403 transitions) aren't modeled.
- Only one media type schema per request or response is selected (preferring `application/json` or `*+json`), and `discriminator` without an explicit `mapping` table doesn't narrow variant properties.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-openapi.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
