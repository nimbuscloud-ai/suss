from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def load_row(table: str) -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def load_item(is_archived: bool) -> None:
    table = "orders"
    if is_archived:
        table = "archived_orders"
    load_row(table)
