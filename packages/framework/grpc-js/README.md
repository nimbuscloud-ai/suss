# @suss/framework-grpc-js

Framework pack placeholder for [`@grpc/grpc-js`](https://github.com/grpc/grpc-node/tree/master/packages/grpc-js) services and clients in TypeScript and JavaScript.

```sh
suss extract -f grpc-js --allow-empty
```

## What suss reads

This pack is registered under `-f grpc-js` and has `rpc` provider and consumer sides declared, but it doesn't define any patterns yet. Extracting with `-f grpc-js` doesn't write any summaries, and `suss init` doesn't suggest it.

## Options

This pack doesn't take any options.

## What it can't read

- `@grpc/grpc-js` server registrations, `@grpc/proto-loader` bindings, `ts-proto` stubs, and client RPC calls aren't extracted yet.

## More

- [Boundary semantics](../../../docs/theory/boundary-semantics.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-grpc-js.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
