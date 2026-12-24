from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def load_row(table: str) -> None:
    table = f"app_{table}"
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def orders() -> None:
    load_row("orders")


def users() -> None:
    load_row("users")
