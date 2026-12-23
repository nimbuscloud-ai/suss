# @suss/contract-wrangler design notes

Internal summary layout and environment merging details for `@suss/contract-wrangler`.

## Summary layout

Each top-level Worker and each `[env.<name>]` override produces a `Deployment` (`name` defaults to `<rootName>-<env>`):

- **Runtime configuration**: one `library` summary per deployment with `runtime-config` boundary binding (`recognition: "wrangler"`, `deploymentTarget: "worker"`, `instanceName: scriptName`). Both `[vars]` keys and binding names (`kv_namespaces`, `r2_buckets`, `d1_databases`, `queues.producers`) are listed in `metadata.runtimeContract.envVars`, with string `[vars]` values recorded under `envVarValues` so code that addresses a store through `env.TABLE` can be grounded by the storage checker.
- **Stores**: `kv_namespaces` (`cloudflare-kv`), `r2_buckets` (`r2`), and `d1_databases` (`d1`) emit `library` summaries with `storage` bindings keyed by the binding name (`container`), while the underlying `id`, `bucket_name`, or `database_name` is stored in `metadata.storageContract.physicalTable`. Duplicate stores across environments that don't override the binding block are emitted once.
- **Queues**: `queues.producers` emit `library` summaries and `queues.consumers` emit `consumer` summaries on `cloudflare-queues`, with `deployableUnit` set on each consumer.

## Environment inheritance and code scopes

- Wrangler replaces a whole block when an environment declares its own (`vars`, `kv_namespaces`, `r2_buckets`, `d1_databases`, `queues`). Variables and bindings inherited unchanged from the top level get `envVarSources[name] = "globals"`, while environment-defined ones get `"template"`.
- `metadata.codeScope` uses `{ kind: "codeUri", path, entry }` from the Worker's directory and `main` entry file (falling back to the directory when `main` points to a built bundle that isn't in source).
