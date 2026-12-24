from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def find(table: str, filter_by: dict[str, str]) -> None:
    column, value = next(iter(filter_by.items()))
    with engine.connect() as conn:
        conn.execute(
            text(f"SELECT id FROM {table} WHERE {column} = :v"), {"v": value}
        )


def find_order() -> None:
    find("orders", {"order_id": "o-1"})


def find_user() -> None:
    find("users", {"email": "a@b.c"})
