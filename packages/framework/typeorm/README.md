# @suss/framework-typeorm

Storage pack for [TypeORM](https://typeorm.io/) repositories injected with `@nestjs/typeorm` in TypeScript and JavaScript.

```sh
suss extract -f nestjs-rest -f typeorm
```

```ts
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
  ) {}

  findOpen() {
    return this.orders.find({ where: { status: "open" }, select: ["id"] });
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `@InjectRepository(Order)` | repository calls on that constructor field against the table from `@Entity("orders")`, `@Entity({ name: "orders" })`, or the snake_case class name (`OrderLine` becomes `order_line`) |
| `.find({ where, select })`, `.findOne(...)`, `.findOneOrFail(...)`, `.findAndCount(...)` | a read on the entity's table, with `where` keys as the selector and `select` columns (array or flag object) as fields (`["*"]` when omitted) |
| `.findBy(where)`, `.findOneBy(...)`, `.findOneByOrFail(...)`, `.findAndCountBy(...)` | a read of `["*"]` with `where` keys as the selector |
| `.count({ where })`, `.exists({ where })`, `.countBy(where)`, `.existsBy(where)` | a read with the condition's keys as the selector |
| `.save(entity)`, `.insert(entity)`, `.upsert(entity, ...)` | a write of the keys on the entity or array of entities (`["*"]` when not written as an object literal) |
| `.update(where, partial)`, `.increment(where, col, n)`, `.decrement(where, col, n)` | a write with `where` keys as the selector and the updated keys or named column as fields |
| `.delete(where)`, `.softDelete(where)`, `.restore(where)`, `.remove(entity)`, `.softRemove(entity)` | a write of `["*"]` (with `where` keys as the selector on `delete`, `softDelete`, and `restore`) |
| `this.dataSource.query(sql)` or `this.manager.query(sql)` | SQL reads and writes parsed per table on dependencies injected with `@InjectDataSource()` or `@InjectEntityManager()` |

## Options

```sh
suss extract -f nestjs-rest -f typeorm=suss.typeorm.json
```

```json
{
  "storageSystem": "postgresql",
  "scope": "default"
}
```

Both keys are optional:

- `storageSystem` (`"postgresql"`, `"mysql"`, or `"sqlite"`): defaults to `"postgresql"`. `suss init` fills `suss.typeorm.json` from a string `type` in `TypeOrmModule.forRoot(...)`, `TypeOrmModule.forRootAsync(...)`, or `new DataSource(...)`.
- `scope`: connection label, `"default"` when unset.

Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- Pass `-f typeorm` alongside `-f nestjs-rest` (or another NestJS pack) to attach repository calls to controller or handler units.
- Repositories built directly with `dataSource.getRepository(Order)`, custom repository classes, `repo.manager`, `repo.transaction`, and `createQueryBuilder(...)` chains aren't followed.
- `relations` options in `find(...)` aren't expanded into reads on the related entity's table, and `@Entity({ schema })` prefixes aren't added to the table name.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-typeorm.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
