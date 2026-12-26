from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def orders(given: str | None = None) -> None:
    table = "orders"
    if given:
        table = given
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})
