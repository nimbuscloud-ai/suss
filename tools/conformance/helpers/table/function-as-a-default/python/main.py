from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def plain(table: str) -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def archived(table: str) -> None:
    with engine.connect() as conn:
        conn.execute(
            text(f"SELECT id FROM archive_{table} WHERE id = :id"), {"id": "1"}
        )


def with_default(table: str, fn=plain) -> None:
    fn(table)


def orders() -> None:
    with_default("orders")


def users() -> None:
    with_default("users", archived)
