# @suss/framework-mongoose

Storage pack for [Mongoose](https://mongoosejs.com/) MongoDB models in TypeScript and JavaScript.

```sh
suss extract -f express -f mongoose
```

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
| `mongoose.model("Order", schema, collection?)` | the collection name from `collection`, then `new Schema(..., { collection })`, then the lowercased regular plural of the model name (`"orders"`) |
| `Order.find(filter, projection)`, `Order.findOne(filter, projection)` | a read on `"orders"`, with `filter` keys as the selector and included `projection` fields (`{ status: 1 }` or `"status"`; exclusion-only or omitted projections record `["*"]`) |
| `Order.findById(id, projection)` | a read with selector `["_id"]` and the projected fields |
| `Order.countDocuments(filter)`, `.exists(filter)`, `.distinct(field, filter)` | a read with `filter` keys as the selector (and `field` on `distinct`) |
| `Order.create(doc)`, `.insertMany(docs)`, `.replaceOne(filter, doc)`, `.findOneAndReplace(filter, doc)` | a write of the document keys (`["*"]` when any item isn't a readable object) |
| `Order.updateOne(filter, update)`, `.updateMany(...)`, `.findOneAndUpdate(...)`, `.findByIdAndUpdate(id, update)` | a write with `filter` keys (or `["_id"]`) as the selector and fields under `$set`, `$inc`, or other `$` operators alongside direct keys |
| `Order.deleteOne(filter)`, `.deleteMany(...)`, `.findOneAndDelete(...)`, `.findByIdAndDelete(id)` | a write of `["*"]` with `filter` keys (or `["_id"]`) as the selector |
| `doc.save()` | a write of `["*"]`, tracing `doc` back to `new Order(...)` or the Mongoose query that returned it |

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

- Pass `-f mongoose` alongside a pack that discovers routes or entrypoints. Mongoose calls attach to enclosing units rather than creating units themselves.
- Irregular English plurals (such as `Person` to `people`) aren't built into the default pluralizer. Pass an explicit collection name to `mongoose.model(...)` or `new Schema(..., { collection })` for irregular model names.
- `aggregate(...)`, `bulkWrite(...)`, `populate(...)`, array-pipeline updates, `Model.where(...)` query chains, `Model.discriminator(...)`, `Model.collection` driver calls, and document instance methods other than `save()` aren't read.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-mongoose.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
