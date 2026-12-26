from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def orders(ready: bool) -> None:
    table = None
    if ready:
        table = "orders"
    if table:
        with engine.connect() as conn:
            conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})
