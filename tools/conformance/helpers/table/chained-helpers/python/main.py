from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def raw_load(table: str) -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def app_load(name: str) -> None:
    raw_load(f"app_{name}")


def orders() -> None:
    app_load("orders")


def users() -> None:
    app_load("users")
