from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def touch(mode: str, table: str) -> None:
    with engine.connect() as conn:
        if mode == "write":
            conn.execute(
                text(f"INSERT INTO {table} (id) VALUES (:id)"), {"id": "1"}
            )
            return
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def read_orders() -> None:
    touch("read", "orders")


def write_orders() -> None:
    touch("write", "orders")
