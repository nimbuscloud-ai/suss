# @suss/framework-sqlalchemy

Storage pack for [SQLAlchemy](https://www.sqlalchemy.org/) ORM and Core queries in Python.

```sh
suss extract -f fastapi -f sqlalchemy=suss.sqlalchemy.json
```

```python
from sqlalchemy import select
from sqlalchemy.orm import Session

def get_order(db: Session, order_id: int) -> Order | None:
    stmt = select(Order).where(Order.id == order_id)
    return db.execute(stmt).scalar_one_or_none()
```

## What suss reads

| You write | suss records |
|---|---|
| `select(Order).where(Order.id == order_id)` | a read on `Order`'s `__tablename__` (or class name), with selected model columns (`select(Order.id)`) as fields and `where` / `filter` / `filter_by` columns (including inside `and_`, `or_`, `not_`) as the selector |
| `insert(Order).values(status="paid")`, `update(Order)...`, `delete(Order)...` | a write on `Order`'s table, with `.values(...)` keyword arguments as fields |
| `db.query(Order).filter_by(id=1).first()` or `Order.query().filter(...).all()` | one read per query chain on `Session` or `Query` (including sessions from `sessionmaker`, `scoped_session`, `with Session() as db:`, and custom base-class helpers typed `-> Query`) |
| `db.add(order)`, `.add_all(...)`, `.merge(...)`, `.delete(...)`, `.flush()`, `.commit()`, `bulk_*` | a write on the model typed or constructed for the argument (`db.commit()` records a session write without a table name) |
| `items = relationship("OrderItem")` or `Mapped[list[OrderItem]]` | model relationships from `sqlalchemy.orm.relationship`, resolving calls on `order.items` to `OrderItem` |
| `text("SELECT id FROM orders WHERE tenant_id = :t")` | SQL reads and writes parsed per table, tracking bind parameters from `.bindparams(...)` or `db.execute(text(...), params)` |

## Options

```sh
suss extract -f fastapi -f sqlalchemy=suss.sqlalchemy.json
```

```json
{
  "storageSystem": "postgresql"
}
```

`storageSystem` (`"postgresql"`, `"mysql"`, or `"sqlite"`) is required because the database engine comes from the runtime connection URL rather than Python code. When you pass `-f sqlalchemy` without config, suss leaves the pack out of the run and reports the missing option in [pack health](../../../docs/guides/fix-an-empty-run.md). Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- Pass `-f sqlalchemy=...` alongside a pack that discovers routes or tasks (such as `-f fastapi`, `-f flask-restx`, or `-f celery`). SQLAlchemy calls attach to enclosing units rather than creating units themselves.
- When a helper function builds a query internally and returns it without the model visible at the `.all()` or `.first()` call site, suss can't see which table the read targets and skips it.
- Model class names written in lowercase aren't recognized as models because suss tells classes apart from local variables by case.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-sqlalchemy.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
