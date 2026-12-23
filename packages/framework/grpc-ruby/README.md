# @suss/framework-grpc-ruby

Framework pack placeholder for [gRPC Ruby](https://grpc.io/docs/languages/ruby/) (`grpc` gem) services and clients.

```sh
suss extract -f grpc-ruby --allow-empty
```

## What suss reads

This pack is registered under `-f grpc-ruby` and has `rpc` provider and consumer sides declared, but it doesn't define any patterns yet. Extracting with `-f grpc-ruby` doesn't write any summaries, and `suss init` doesn't suggest it.

## Options

This pack doesn't take any options.

## What it can't read

- Ruby gRPC service implementations and client stub calls aren't extracted yet.

## More

- [Boundary semantics](../../../docs/theory/boundary-semantics.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-grpc-ruby.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
