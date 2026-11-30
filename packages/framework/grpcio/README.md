# @suss/framework-grpcio

The Python pack for gRPC services and clients written with
[grpcio](https://grpc.io/docs/languages/python/), both the blocking API
and `grpc.aio`. It is registered under `-f grpcio` and has no patterns
yet, so it reads nothing. It declares no dependency, so `suss init`
suggests it to no project.

A servicer's methods bind to `rpc` boundaries named
`package.Service/Method`, and a call on a stub binds to the method it
calls. [Boundary semantics](https://suss.sh/theory/boundary-semantics)
describes the `rpc` boundary.

## Where it fits in suss

The pack is plain data that the Python adapter reads, and it ships
inside `@suss/packs`.
