# @suss/framework-mongoose

Storage pack for [Mongoose](https://mongoosejs.com/) MongoDB models in TypeScript and JavaScript.

```sh
suss extract -f node -f mongoose
```

Pass `-f mongoose` alongside a route pack (such as `-f express`, `-f fastify`, or `-f hono`) or `-f node` for standalone exported functions.

```ts
import mongoose, { Schema } from "mongoose";

const Order = mongoose.model(
  "Order",
  new Schema({ customerId: String, status: String }),
);

export async function listOrders(customerId: string) {
  return Order.find({ customerId }, "status");
}
```

## What suss reads

| You write | suss records |
|---|---|
| `mongoose.model("Order", schema, collection?)` | maps `Order` to `collection`, `new Schema(..., { collection })`, or the lowercased plural `"orders"`, pairing readers and writers of that collection |
| `Order.find(filter, projection)`, `Order.findOne(filter, projection)` | a read on `orders` filtered by `filter` keys, limited to included `projection` fields (or the full document when omitted or exclusion-only) |
| `Order.findById(id, projection)` | a read on `orders` filtered by `_id` |
| `Order.countDocuments(filter)`, `.exists(filter)`, `.distinct(field, filter)` | a read on `orders` filtered by `filter` keys (recording `field` on `distinct`) |
| `Order.create(doc)`, `.insertMany(docs)`, `.replaceOne(filter, doc)`, `.findOneAndReplace(filter, doc)` | a write of the document keys on `orders` |
| `Order.updateOne(filter, update)`, `.updateMany(...)`, `.findOneAndUpdate(...)`, `.findByIdAndUpdate(id, update)` | a write of fields under `$set`, `$inc`, and other `$` operators (plus direct keys), filtered by `filter` or `_id` |
| `Order.updateMany(filter, [{ $set: ... }])` | a full-document write on `orders` when the update is an aggregation-pipeline array |
| `Order.deleteOne(filter)`, `.deleteMany(...)`, `.findOneAndDelete(...)`, `.findByIdAndDelete(id)` | a full-document write on `orders`, filtered by `filter` or `_id` |
| `doc.save()` | a full-document write on `orders`, tracing `doc` back to `new Order(...)` or the query that loaded it |
| query on a Mongoose `Model` whose `.model(...)` call can't be traced | a MongoDB read or write recorded without a collection name |

## Options

```sh
suss extract -f express -f mongoose=suss.mongoose.json
```

```json
{
  "scope": "analytics"
}
```

`scope` is optional and defaults to `"default"`. Set it when a project connects to more than one MongoDB deployment and you want their collection accesses paired separately. Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- Irregular English plurals (such as `Person` to `people`) aren't built into the default pluralizer unless an explicit collection name is passed to `mongoose.model(...)` or `new Schema(..., { collection })`.
- `aggregate(...)`, `bulkWrite(...)`, `populate(...)`, `Model.where(...)` query chains, `Model.discriminator(...)`, `Model.collection` driver calls, and document instance methods other than `save()` aren't read.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-mongoose.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
