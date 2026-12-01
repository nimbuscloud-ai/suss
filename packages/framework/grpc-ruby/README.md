# @suss/framework-grpc-ruby

The Ruby pack for gRPC services and clients written with the
[grpc gem](https://grpc.io/docs/languages/ruby/). It is registered
under `-f grpc-ruby` and has no patterns yet, so it reads nothing. It
declares no dependency, so `suss init` suggests it to no project.

A service class's methods bind to `rpc` boundaries named
`package.Service/Method`, and a call on a stub binds to the method it
calls, whether Ruby spells it `say_hello` or the `.proto` spells it
`SayHello`. [Boundary semantics](https://suss.sh/theory/boundary-semantics)
describes the `rpc` boundary.

## Where it fits in suss

The pack is plain data that the Ruby adapter reads, and it ships inside
`@suss/packs`.
