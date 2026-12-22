# Design of `@suss/framework-sqlalchemy`

The [README](./README.md) lists what this pack reads for Python projects using SQLAlchemy.

## Matching chains by declared return type

Python services frequently hide SQLAlchemy behind a base-class helper (`Orders.query().filter_by(id=1).first()`) so handler files never import `sqlalchemy`. Gating on `import sqlalchemy` in the calling file would miss those queries.

Instead, `queryCalls` matches chains starting on `typed({ from: ["sqlalchemy.orm"], named: ["Query", "Session"] })` or `typed({ from: ["sqlalchemy"], named: ["Select", "Update", "Delete", "Insert"] })`, alongside `statementCalls` for `imported({ from: ["sqlalchemy"], named: ["select", "insert", "update", "delete"] })`. When `Base.query` carries a `-> Query` return annotation (or a session factory comes from `sessionmaker` / `scoped_session`, declared via `makesWhenCalled`), the Python adapter resolves `Orders.query()` to `Query` in every subclass file without requiring a local `sqlalchemy` import.

Each chain is evaluated once at its outermost call (`{ outermost: true }`), collapsing `db.query(Order).filter(Order.id == 1).first()` into a single `storage-access` effect.

## Session execution methods

In SQLAlchemy 2.0, `db.execute(select(Order).where(...)).scalars().all()` contains two chains: the inner `select(Order)...` statement chain and the outer `db.execute(...)` session chain. `SESSION_RECORDS_NOTHING` marks `execute`, `scalars`, `scalar`, `begin`, `rollback`, `close`, `expire`, `expire_all`, `expunge`, and `expunge_all` with `{ kind: "nothing" }` when a session chain starts with them, preventing a duplicate tableless effect alongside the statement chain's own `Order` access.

## Target models and columns

`chainReading` resolves the target model class in order from:

1. Argument 0 at the start of the chain (`select(Order)`, `select(Order.id)`, `db.query(Order)`, `db.get(Order, 1)`, `db.add(order)`).
2. Argument 0 of a chained `select_from(Order)` or `join(Order)`.
3. The receiver at the start of the chain (`Order.query()`).

For instance arguments such as `db.add(order)`, `@suss/adapter-python` resolves `order`'s class from parameter annotations (unwrapping `Optional`, unions, and cross-module `Annotated[Order, Depends(...)]` aliases), constructor calls (`Order(...)`, `Order.model_validate(...)`), `db.get(Order, ...)`, or helper return annotations. `notFrom: ["sqlalchemy"]` filters out SQLAlchemy expression types (`func.count()`) so they aren't mistaken for model classes, and Python's `classNameOf` requires CapWords class names to separate classes from local variables. Once resolved, `TABLE_NAMING` uses the class's `__tablename__` attribute when present and falls back to `className`.

Selected `fields` only accept column attributes read off that resolved model (`select(Order.id)` records `id`, while `db.get(Order, token.sub)` ignores `token.sub`), plus keyword arguments on `.values(...)` calls for 2.0 `insert` / `update` statements. `selector` collects keyword arguments and `==` column comparisons on the resolved model across `where`, `filter`, and `filter_by` steps, walking inside `and_`, `or_`, and `not_`.

## Return-value words (`PackWords`) and composition

Because SQLAlchemy's own Python source isn't read as project code, `SQLALCHEMY_MODEL_CALLS` declares `PackWords` (`givesBackOne`, `givesBackOneOfArgument`, `givesBackOneOfImport`) across `DeclarativeBase`, `declarative_base`, and `DeclarativeBaseNoMeta`. Those facts tell the Python resolution rules that `db.get(Order, 1)`, `db.query(Order).first()`, and `db.execute(select(Order)).scalar_one()` yield an `Order` instance so method calls and `relationship(...)` accesses (`order.items`) on the result resolve to the target model.

`withSqlalchemy(pack, options)` merges raw `text(...)` statements, query chains, statement chains, `classBodies`, and `words` into another `PythonPack` (and `@suss/framework-sqlmodel` reuses the exported `queryChains`, `statementChains`, `rawStatements`, and `withStatements` helpers).
