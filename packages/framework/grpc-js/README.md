# @suss/framework-grpc-js

The pack for gRPC services and clients written with
[`@grpc/grpc-js`](https://github.com/grpc/grpc-node/tree/master/packages/grpc-js).
It is registered under `-f grpc-js` and has no patterns yet, so it reads
nothing. It declares no dependency, so `suss init` suggests it to no
project.

A server binds each handler to an `rpc` boundary named
`package.Service/Method`, and a client binds each call to the method it
calls. [Boundary semantics](https://suss.sh/theory/boundary-semantics)
describes the `rpc` boundary, and how a client that never says its
package still meets the method a `.proto` declares.

## Where it fits in suss

The pack is declared with `@suss/recognize`, and it ships inside
`@suss/packs`. The TypeScript adapter runs it.
