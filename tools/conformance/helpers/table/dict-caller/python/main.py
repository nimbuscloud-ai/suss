from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def load_row(table: str) -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def skip(table: str) -> None:
    return None


ACTIONS = {"load": load_row, "skip": skip}


def orders() -> None:
    load_row("orders")


def users(action: str) -> None:
    ACTIONS[action]("users")
