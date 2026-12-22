# @suss/framework-typeorm

Storage pack for [TypeORM](https://typeorm.io/) repositories injected with `@nestjs/typeorm` in TypeScript and JavaScript.

```sh
suss extract -f nestjs-rest -f typeorm
```

Pass `-f typeorm` alongside `-f nestjs-rest` (or another NestJS pack) to record repository queries on your controllers and handlers.

```ts
import { Controller, Get } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Entity, Repository } from "typeorm";

@Entity("orders")
export class Order {
  status!: string;
}

@Controller("orders")
export class OrdersController {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
  ) {}

  @Get("open")
  findOpen() {
    return this.orders.find({ where: { status: "open" }, select: ["id"] });
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `@InjectRepository(Order)` | links `this.orders` to the table from `@Entity("orders")`, `@Entity({ name })`, or snake_case (`OrderLine` becomes `order_line`) |
| `.find({ where, select })`, `.findOne(...)`, `.findOneOrFail(...)`, `.findAndCount(...)` | a read of the `select` columns (or all columns), filtered by the keys in `where` |
| `.findBy(where)`, `.findOneBy(...)`, `.findOneByOrFail(...)`, `.findAndCountBy(...)` | a read of all columns, filtered by the keys in `where` |
| `.count({ where })`, `.exists({ where })`, `.countBy(where)`, `.existsBy(where)` | a read filtered by the keys in `where` |
| `.save(entity)`, `.insert(entity)`, `.upsert(entity, ...)` | a write of the keys on the entity or entity array (or all columns when suss can't trace which fields were set, such as an uncalled parameter) |
| `.update(where, partial)`, `.increment(where, col, n)`, `.decrement(where, col, n)` | a write of the updated keys or named column, filtered by `where` |
| `.delete(where)`, `.softDelete(where)`, `.restore(where)` | a full-row write filtered by `where` |
| `.remove(entity)`, `.softRemove(entity)` | a full-row write on the entity's table |
| `this.dataSource.query(sql)`, `this.manager.query(sql)` | SQL reads and writes per table on `@InjectDataSource()` or `@InjectEntityManager()` fields |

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

- Repositories built directly with `dataSource.getRepository(Order)`, custom repository classes, `repo.manager`, `repo.transaction`, and `createQueryBuilder(...)` chains aren't followed.
- `relations` options in `find(...)` aren't expanded into reads on the related entity's table, and `@Entity({ schema })` prefixes aren't added to the table name.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-typeorm.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
