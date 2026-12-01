# @suss/framework-connect

The pack for services and clients written with
[Connect-ES](https://github.com/connectrpc/connect-es). It is
registered under `-f connect` and has no patterns yet, so it reads
nothing. It declares no dependency, so `suss init` suggests it to no
project.

A Connect method is a gRPC method reached over another wire, so a
handler and a client bind to the same `rpc` boundary a gRPC server and
client do, named `package.Service/Method`, with `connect` as the
transport. [Boundary semantics](https://suss.sh/theory/boundary-semantics)
describes the `rpc` boundary.

## Where it fits in suss

The pack is declared with `@suss/recognize`, and it ships inside
`@suss/packs`. The TypeScript adapter runs it.
