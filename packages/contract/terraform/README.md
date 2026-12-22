# @suss/contract-terraform

Contract reader for Terraform HCL configurations (`.tf` files and module directories), driven by provider packs such as `@suss/terraform-aws` and `@suss/terraform-gcp`.

```sh
suss contract --from terraform infra/terraform -o summaries/infra.json
suss check --dir summaries/
```

```hcl
resource "aws_dynamodb_table" "orders" {
  name      = "${local.environment}-orders-v1"
  hash_key  = "order_id"
  range_key = "placed_at"

  attribute {
    name = "order_id"
    type = "S"
  }

  global_secondary_index {
    name     = "by-customer-v1"
    hash_key = "customer_id"
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `.tf` files and local `module` blocks | resources across root and child modules |
| resources matched by a provider pack | storage, queue, metric, or deployable boundaries |
| `"${local.env}-orders"` interpolations | resolved strings or pattern names with `{}` holes |
| `dynamic` blocks and `jsonencode(...)` | expanded blocks and parsed JSON schemas |
| `required_providers` version ranges | provider pack rules filtered by version |

Generated summaries pair against code packs (storage, queues, env vars) and cross-resource metric alerts in `suss check`.

## Options

On the CLI, `suss contract --from terraform <file-or-dir>` accepts `-o <file>`, `--allow-empty`, and `--code-scope <instance>=<dir>` (maps container deployables without a handler attribute to their source directory). From Node, `terraformFileToSummaries(target, { packs, codeScopes?, projectRoot? })` and `terraformToSummaries(source, sourceFile, options)` take the list of `TerraformPack` definitions to apply.

## What it can't read

- Resources without a matching entry in any loaded provider pack (such as IAM policies or subnets), and resources created via top-level `for_each` or `count` (read once as written).
- Remote `module` sources (Registry, Git, S3), apply-time attributes (`id`, `arn`, `self_link`), root `var.*` defaults for resource names, and schemas loaded from external files or variables.
- Secret contents or container source directories unless `--code-scope` (`codeScopes`) is supplied.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-terraform.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
