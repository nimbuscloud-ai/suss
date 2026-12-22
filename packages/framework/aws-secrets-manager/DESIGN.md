# Design of `@suss/framework-aws-secrets-manager`

The [README](./README.md) lists what this pack reads for `@aws-sdk/client-secrets-manager`.

## Secrets as storage boundaries

Although services fetch secrets as configuration, `runtime-config` isn't the right boundary model for them:

1. A `runtime-config` boundary is keyed to a single deployable unit `(deploymentTarget, instanceName)` whose fields are environment variable names declared on that unit. A secret lives outside any one unit and is often shared between producers (rotation jobs) and consumers (application services).
2. `checkRuntimeConfig` reports every undeclared environment variable read on a deployable unit as a `boundaryFieldUnknown` error. Putting secret identifiers onto `runtime-config` would fail `suss check` whenever a unit's environment block didn't declare the secret name as an environment variable.

Modeling each secret as a `storage` container under `aws.secretsmanager` lets multiple services read and write the same named resource without false findings when a template reader doesn't declare a provider side for secrets. Commands match via `constructedFrom("@aws-sdk/client-secrets-manager")`, ignoring look-alike command classes from other modules.
