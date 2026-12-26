from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def orders(given: list[str] | None = None) -> None:
    table = "orders"
    for next_table in given or []:
        table = next_table
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})
