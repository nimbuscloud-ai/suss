from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def load_row(table: str = "orders") -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def default_orders() -> None:
    load_row()


def users() -> None:
    load_row("users")
