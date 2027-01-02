---
title: Generic boundary findings
description: Field, shape and selector findings that apply across storage, runtime config, GraphQL and message buses.
---

# Generic boundary findings

These four kinds aren't tied to one protocol. The first three come out of every per-domain checker, and the fourth so far only out of the storage one.

Read `binding.semantics.name` to see which domain you are in (`storage`, `runtime-config`, `graphql-operation`, `message-bus`), and `aspect` to see which direction the failure runs in.

They replaced the per-domain enums earlier versions had, where `storageReadFieldUnknown`, `envVarUnprovided` and `graphqlSelectionFieldUnknown` were three names for one thing.

### `boundaryFieldUnknown`

**Severity:** error for a read or a write against a contract in the run, and for a column that a copy of a table and the database disagree on having. Warning for a construct or send aspect, where suss never extracted the provider, and where two declarations of a table disagree and neither is known to match the database.

The consumer references a field the provider's contract doesn't declare. A read of a missing field comes back undefined without raising an error, and the code goes on to branch on a value that was never there.

The construct and send aspects and the missing-provider case stay warnings, because they can't state that outcome.

**Legitimate when:** the provider is in a service or a contract source you haven't extracted. Suppress with `.sussignore` and `effect: mark`.

**A bug when:** a typo, an unfinished rename, or stale code reading a field that was removed. Fix the consumer, or restore the contract.

#### Runtime config

```
[ERROR] boundaryFieldUnknown
  process.env.STRIPE_API_KEY read by chargeCard is not declared in the environment of a deployment that runs it. At runtime it resolves to undefined there, changing which execution paths the code takes.
  read: src/lib/payments.ts::chargeCard (src/lib/payments.ts:14)
  not declared by: Checkout, Refund
  boundary: @suss/runtime-node (os)
  to silence this one, add to the rules in .sussignore.yml:
    - kind: boundaryFieldUnknown
      boundary: "runtime-config STRIPE_API_KEY"
      consumer: { field: "STRIPE_API_KEY" }
      deployments: ["Checkout","Refund"]
      reason: TODO say why you accept this
```

One finding covers one read, however many deployments run it without the variable.

The rule it prints accepts the variable in the deployments the finding lists, and keeps matching when the code that reads it moves to another file. A deployment the rule leaves out, including one added later, is still reported.

A deployment runs a read when a call from its handler reaches the function that makes it. So a client file every handler imports is charged only to the handlers that call into it.

A read in a file that a deployment loads but never calls into is listed under `unchecked.runtimeConfig` instead.

A Lambda function that sets `AWS_LAMBDA_EXEC_WRAPPER` starts through a script, and that script can set more variables. suss doesn't read the script, so the finding gets low confidence there.

#### Runtime config: variables a deployment can leave out

A read the code already copes with isn't reported. That is a read with a fallback, as in `process.env.STRIPE_API_KEY ?? ""` or `Number(process.env.PORT) || 5000`, or one whose value is used only after a presence test, when the path a missing value takes returns instead of throwing:

```ts
const key = process.env.STRIPE_API_KEY;
if (!key) {
  return { statusCode: 500, body: "payments are not configured" };
}
```

A variable that the code only compares with a fixed value isn't reported either. A missing value isn't equal to `"true"`, so this code skips the logging and goes on:

```ts
if (process.env.LOG_QUERIES === "true") {
  logQueries();
}
```

It's reported when the code throws, or exits with a failure, on the way a missing value takes:

```ts
if (process.env.STORAGE !== "s3") {
  throw new Error("only s3 is supported");
}
```

The result of the comparison can also be in a name, as in `const usesS3 = process.env.STORAGE === "s3"`. suss follows that name through its file, so a later `if (!usesS3) { throw … }` there is reported too.

suss doesn't follow the result into an object's field, out of the function that returns it, or through an export into another file. When the code that uses it there throws, the missing variable isn't reported. A Ruby instance variable such as `@on` is followed inside its class.

The summary marks each of these reads that isn't reported `defaulted: true` on its `config-read` effect, and the check leaves it out. The code already says what happens when the variable is missing.

A comparison can also decide whether the code gets to another read. A deployment of this code can leave out both variables:

```ts
if (process.env.PAYMENTS === "stripe") {
  connect(process.env.STRIPE_API_KEY);
}
```

Once the deployment sets `PAYMENTS`, it needs `STRIPE_API_KEY` too, and a missing one is reported. If the code throws without `PAYMENTS`, only `PAYMENTS` is reported until the deployment sets it.

A read in the `else` branch, or under `!process.env.PAYMENTS`, does happen without `PAYMENTS`, so it's reported. So is a read under a condition that suss can't decide.

suss doesn't see that a program sets a variable itself, as in `process.env.PAYMENTS = "stripe"`, so a read that depends on such a variable is left out although it can happen.

To see the finding, read the variable where the code uses it without a test, as `chargeCard` does above.

#### GraphQL

```
[ERROR] boundaryFieldUnknown
  GraphQL operation "GetUser" selects "User.email" but the provider's schema doesn't declare that field on "User". The selection is probably left over from before a schema change.
```

The server rejects the whole operation at validation, so every operation using that selection fails outright. A selection kept in a shared fragment breaks every operation that spreads it.

When the schema without the field is a file in the client's own package, and the server is somewhere else, the finding gives that file's path. The file may be an old copy, and then the fix is to update it:

```
[ERROR] boundaryFieldUnknown
  GraphQL operation "GetUser" selects "User.email" but apps/web/schema.graphql, the schema in the client's own package, doesn't declare that field on "User". Either that file is out of date, or the selection is left over from before a schema change.
```

A root field such as `Query.orders` is reported when suss read the service's resolvers and none of them implements it. The field goes under [`unchecked.graphqlFields`](/reference/cli/check#unchecked) instead when the schema declares it, or when suss couldn't read some of the resolvers and has no schema to look in.

#### Message bus

The consumer reads a field off the message body:

```
[WARNING] boundaryFieldUnknown
  OrderConsumer.handler reads "totalAmount" off a message on aws_sqs channel "OrdersQueue" but this run has no producer that sends "totalAmount". Either a producer renamed or removed the field, or the consumer expects a field that was never sent.
```

A queue takes a string. Neither side type-checks the payload, and the consumer throws on every message.

A producer whose body suss can't read takes the channel out of the comparison. A missing finding here doesn't mean the two sides agree.

#### Storage

A project declares a table twice, such as a Drizzle copy of the tables a Rails schema owns:

```
[ERROR] boundaryFieldUnknown
  orders.producttype: src/db/schema.ts declares the column and db/schema.rb has no such column. Every query through the copy that selects it fails.
```

A dump of the database, such as Rails' `db/schema.rb`, is the provider, and the other declaration is the copy.

| Case | Reported as |
|---|---|
| The copy declares a column the database lacks. | error |
| The copy leaves out a NOT NULL column without a default. The database refuses every insert through it. | error |
| The copy leaves out a nullable or defaulted column, which is how Drizzle and Prisma are meant to be used. | not reported |
| A column is on one side only, and neither declaration is known to match the database. | warning, since either side could be out of date |

Two declarations are compared only when their primary keys agree, as described under `boundaryShapeMismatch`. The rule suss prints for one of these keys on the store and the field, such as `boundary: "postgresql:orders"` with `consumer: { field: "productType" }`.

### `boundaryFieldUnused`

**Severity:** warning, dropping to info where suss couldn't run the check at all.

The provider declares a field the consumers never reference. You can't name an input that gives a wrong result here: an unread field doesn't break anything at runtime, and whether it's dead or reserved is intent the repository doesn't state.

```
[WARNING] boundaryFieldUnused
  Checkout declares environment variable STRIPE_KEY but its codeScope has no code that reads process.env.STRIPE_KEY.
```

**Legitimate when:** the field is reserved for something that hasn't landed, or read by code outside the extracted scope. Suppress.

**A bug when:** it's dead config from a removed feature, or a renamed field the contract still declares. Take it out of the contract, or restore the consumer.

When a Lambda function has layers, an unused variable gets low confidence. suss doesn't read the code in a layer, and a monitoring layer, for example, reads variables of its own.

#### The info form

The info form means the run couldn't run the check at all:

```
[INFO] boundaryFieldUnused
  cloudformation:template.yaml declares environment variables and these summaries have no environment read in them, so whether code reads them was not checked. If the code reads process.env, extract with the node pack in the framework list (-f node) so the reads are in the summaries.
```

#### Storage

suss stays quiet when any caller reads the table with a default shape (`["*"]`), because then it can't tell whether those callers use the column.

A query that asks for some columns isn't default-shape. So a Prisma call with a `select` or an `include` still leaves the check running over the columns it didn't ask for.

A column a query filters on counts as read, whether the query reads the rows it picks or writes them. For example, `deleteMany({ where: { expires: { lt: cutoff } } })` reads `expires`. An `aspect` of `read` means the field has writers but no readers.

A query on a table whose name suss couldn't read, such as `SELECT total FROM ${table}`, may be on any table of that database. When no other query uses `total`, the finding for that column gets low confidence, and the reason gives the query's unit and line. The other columns keep their high confidence. For `archive_${table}` this goes only for the tables that the name fits, and only when there are several. `check` lists these queries under [`unchecked.stores`](/reference/cli/check#unchecked).

Several unread fields of one store share a [`store` cause](/reference/findings/#causes) and print as one group. A library that reads the table where suss can't see it, such as an auth adapter's accounts table, explains all of them, and the rule the group prints accepts them together.

### `boundaryShapeMismatch`

**Severity:** error or warning, depending on the emitter and the case.

Both sides declare the value and disagree about its form: its type, its nullability, its content type. The `aspect` says which side found the disagreement. The metric checker and the storage checker emit it.

**Legitimate when:** the consumer coerces the value before using it. For two declarations of a table, when the copy only ever reads the column and handles both forms.

**A bug when:** it doesn't. The side that reads the value will act on something other than what arrives. For two declarations of a table, change the copy to match the database, or regenerate it from the database.

This kind is where the message-bus body-shape pairing will report, along with the type-aware runtime-config and GraphQL checks. It takes the place of the per-domain shape kinds earlier versions reserved: `storageTypeMismatch`, `graphqlVariableTypeMismatch`, `requestBodyShapeMismatch` and the rest.

#### Metrics

A monitoring alert compares a series against a single number, but the resource that declares the series says its measurements are a histogram of buckets. There's no single number to compare:

```
[ERROR] boundaryShapeMismatch
  google_monitoring_alert_policy.sweep_refused_sustained#0 compares logging.googleapis.com/user/sweep-refused against a single number, and google_logging_metric.sweep_refused declares that metric's measurements as a histogram of buckets, so there is nothing for the comparison to run against unless the reading reduces each window to a single number first, by setting aggregations.per_series_aligner to one of ALIGN_PERCENTILE_99, ALIGN_PERCENTILE_95, ALIGN_PERCENTILE_50, ALIGN_PERCENTILE_05.
```

Both sides have to say what the value is. When a metric's summary has no `metadata.metricContract.values`, or a reading has no `metadata.metricReading.comparesTo`, suss doesn't compare them.

#### Storage

A project declares a table twice, and the two declarations of a column disagree:

```
[ERROR] boundaryShapeMismatch
  attachments.blob_id: db/schema.rb declares uuid and src/db/schema.ts declares bigint. The database contains uuid values the copy cannot read, and refuses the bigint it writes.

[ERROR] boundaryShapeMismatch
  attachments.created_at: src/db/schema.ts declares a database default and db/schema.rb doesn't declare one on a NOT NULL column. An insert through the copy that leaves it out is refused.
```

| Difference | Reported as |
|---|---|
| The type family differs. Lengths, precisions and enum values are ignored. `varchar` and `text` are one family, and so are `timestamp` and `timestamptz`, and `json` and `jsonb`. | error |
| Nullability differs, in either direction. | error |
| The copy declares a database default the database lacks, on a NOT NULL column, where an insert that leaves it out is refused. | error |
| The copy declares a database default the database lacks, on a nullable column, where NULL is stored silently. | warning |
| The database has a default the copy lacks. | not reported, since the copy supplies a value every time |
| A foreign key points at a different table on each side. | warning |
| A default is on one side only, and neither declaration is known to match the database. | warning, since either side could be out of date |

A type suss has no family for leaves the column unchecked.

Two declared stores are one table when the storage pass would pair them with one query: the engines agree, the scopes are equal, and a name of one agrees with a name of the other, such as a Prisma model's `@@map`.

Each column is compared under the name the database stores it by. `blobId: bigint("blob_id")` is the column `blob_id`. Relations and other derived fields are left out.

A dump of the database is the provider, then a schema with its own migrations beside it, then the file whose path sorts first. A declaration the project marks as the source outranks all three.

#### Primary keys

Columns are compared only when the two primary keys agree on their columns and families.

Two databases can each have a `users` table, such as an auth library's beside an application's own. So keys that differ give one warning for the table in place of every column finding:

```
[WARNING] boundaryShapeMismatch
  users: db/schema.rb keys it on id (uuid) and prisma/schema.prisma keys it on id (String). These may be two databases that each have a table of this name. suss didn't compare any column. If they are, give each its own scope.
```

A side that doesn't declare a primary key leaves the table unchecked.

### `boundarySelectorMismatch`

**Severity:** error.

The consumer picks items by something the provider doesn't key on. A store that accepts only its key attributes refuses the request outright. Every run of this query fails.

```
[ERROR] boundarySelectorMismatch
  InvoiceListFunction.handler picks items on InvoicesTable by "customerId", which is not one of its key attributes (invoiceId). aws.dynamodb refuses a request keyed on anything else, so this fails when it runs.
```

**Legitimate when:** never. The store refuses the query outright.

**A bug when:** always. Query by an attribute the store keys on, or add an index for the one you want.

A contract without `metadata.storageContract.identifies` isn't checked, and neither is an access without a selector.

A query through a secondary index pairs against that index's summary. It's checked against the index's key rather than the table's.
