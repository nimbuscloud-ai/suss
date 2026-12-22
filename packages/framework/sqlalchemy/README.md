# @suss/framework-sqlalchemy

Storage pack for [SQLAlchemy](https://www.sqlalchemy.org/) ORM and Core queries in Python.

```sh
suss extract -f fastapi -f sqlalchemy=suss.sqlalchemy.json
```

Pass `-f sqlalchemy=suss.sqlalchemy.json` alongside the pack that reads your routes or tasks (such as `-f fastapi`, `-f flask-restx`, or `-f celery`).

```python
from fastapi import Depends, FastAPI
from sqlalchemy import select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

app = FastAPI()

class Base(DeclarativeBase):
    pass

class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)

@app.get("/orders/{order_id}")
def get_order(order_id: int, db: Session = Depends()):
    return db.execute(select(Order).where(Order.id == order_id)).scalar_one_or_none()
```

## What suss reads

| You write | suss records |
|---|---|
| `select(Order)`, `select(Order.id, Order.total)` | a read on `Order`'s `__tablename__` (or class name), narrowed to `id` and `total` when columns are listed |
| `.where(Order.id == order_id)`, `.filter(...)`, `.filter_by(id=1)` | records the compared `Order` columns (including inside `and_`, `or_`, `not_`) as the columns the query filters by |
| `insert(Order).values(status="paid")`, `update(Order).values(...)`, `delete(Order)` | a write on `Order`'s table, recording `.values(...)` keyword arguments as written columns |
| `db.query(Order)...first()`, `db.get(Order, id)`, `Order.query()...all()` | one read per query chain on `Session` or `Query` (including sessions from `sessionmaker`, `scoped_session`, and custom base-class helpers) |
| `db.add(order)`, `.add_all(...)`, `.merge(...)`, `.delete(...)`, `bulk_*` | a write on `order`'s model class, resolved from type annotations or constructors |
| `db.flush()`, `db.commit()` | a session write (recorded without a specific table name) |
| `items = relationship("OrderItem")` or `Mapped[list[OrderItem]]` | links `order.items` queries to `OrderItem` |
| `text("SELECT id FROM orders WHERE tenant_id = :t")` | SQL reads and writes per table, matching bind values from `.bindparams(...)` or `db.execute(text(...), params)` |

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

- When a helper function builds a query internally and returns it without the model visible at the `.all()` or `.first()` call site, suss can't see which table the read targets and skips it.
- Model class names written in lowercase aren't recognized as models because suss tells classes apart from local variables by case.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-sqlalchemy.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
