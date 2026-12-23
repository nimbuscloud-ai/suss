# Design of `@suss/framework-aws-ssm`

The [README](./README.md) lists what this pack reads for `@aws-sdk/client-ssm`.

## Parameters as storage boundaries

SSM Parameter Store parameters are modeled under `storage` (`aws.ssm`) rather than `runtime-config` for the same two reasons as Secrets Manager secrets:

1. `runtime-config` scopes environment variables to a single deployable unit `(deploymentTarget, instanceName)`, whereas an SSM parameter is an external named resource that several services can read and write.
2. `checkRuntimeConfig` treats any `runtime-config` read absent from a unit's declared environment variables as a `boundaryFieldUnknown` error. Recording parameter paths as `storage` accesses lets `suss ask` query readers and writers across services without raising false environment errors when an infrastructure contract doesn't declare the parameter.

Commands match via `constructedFrom("@aws-sdk/client-ssm")`. `GetParametersByPathCommand` is omitted until storage containers support prefix-pattern matching against individual parameter names.
