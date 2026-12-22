# @suss/framework-connect

Framework pack placeholder for [Connect-ES](https://github.com/connectrpc/connect-es) services and clients in TypeScript and JavaScript.

```sh
suss extract -f connect --allow-empty
```

## What suss reads

This pack is registered under `-f connect` and has `rpc` provider and consumer sides declared, but it doesn't define any patterns yet. Extracting with `-f connect` doesn't write any summaries, and `suss init` doesn't suggest it.

## Options

This pack doesn't take any options.

## What it can't read

- Connect-ES router registrations, service handlers, and generated client calls aren't extracted yet.

## More

- [Boundary semantics](../../../docs/theory/boundary-semantics.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-connect.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
