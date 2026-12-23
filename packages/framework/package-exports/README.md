# @suss/framework-package-exports

Framework pack for public package boundaries across TypeScript monorepo workspaces.

```sh
suss extract -f package-exports
```

```ts
import { BillingClient, chargeOrder } from "@acme/billing";

export async function submitCheckout(orderId: string, cents: number) {
  const receipt = await chargeOrder(orderId, cents);
  const client = new BillingClient(receipt.accountId);
  return client.recordInvoice(receipt.id);
}
```

## What suss reads

| You write | suss records |
|---|---|
| `workspaces` in `package.json` or `pnpm-workspace.yaml` | discovers every workspace package matching literal and `*` path globs (such as `packages/*` or `packages/*/*`) |
| `exports`, `types`, `main`, or `module` in each package's `package.json` | maps `dist/` build paths back to the TypeScript or JavaScript file under `src/` (checking `types`, `default`, `import`, `module`, and `require` export conditions) |
| exported functions, arrow functions, factories, and classes | one provider summary per public export, factory method, or public class method (following barrel re-exports back to their source function) |
| `import { chargeOrder } from "@acme/billing"` or `import * as billing` | one caller summary per enclosing function and called sibling export, pairing callers with providers in `suss check` and answering `suss ask "what calls @acme/billing::chargeOrder"` and `"what does @acme/billing export"` |

## Options

This pack doesn't take any options.

## What it can't read

- Wildcard subpath patterns (`"./utils/*"`) and custom `exports` conditions outside `types`, `default`, `import`, `module`, and `require` (such as `"development"`-only entries) are skipped, along with negation globs in the workspace manifest.
- Packages that compile to an output directory other than `dist/` (such as `lib/` or `build/`) aren't mapped back to `src/` unless `exports`, `types`, or `main` points directly at `src/`.
- Module-level calls outside any function and bare `new ExportedClass()` calls that don't invoke a method on the instance aren't recorded as callers.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-package-exports.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
