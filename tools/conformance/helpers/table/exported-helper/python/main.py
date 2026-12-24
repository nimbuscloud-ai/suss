from sqlalchemy import create_engine, text

__all__ = ["load_row", "orders"]

engine = create_engine("sqlite:///:memory:")


def load_row(table: str) -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def orders() -> None:
    load_row("orders")
