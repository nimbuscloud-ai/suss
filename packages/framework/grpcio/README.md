# @suss/framework-grpcio

Framework pack placeholder for [gRPC Python](https://grpc.io/docs/languages/python/) (`grpcio`, blocking and `grpc.aio`) servicers and clients.

```sh
suss extract -f grpcio --allow-empty
```

## What suss reads

This pack is registered under `-f grpcio` and has `rpc` provider and consumer sides declared, but it doesn't define any patterns yet. Extracting with `-f grpcio` doesn't write any summaries, and `suss init` doesn't suggest it.

## Options

This pack doesn't take any options.

## What it can't read

- Python `grpcio` servicer classes and blocking or `grpc.aio` stub calls aren't extracted yet.

## More

- [Boundary semantics](../../../docs/theory/boundary-semantics.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-grpcio.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
