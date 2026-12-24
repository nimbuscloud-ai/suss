import os
from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def load_row(name: str) -> None:
    stage = os.environ["STAGE"]
    with engine.connect() as conn:
        conn.execute(
            text(f"SELECT id FROM {stage}_{name} WHERE id = :id"), {"id": "1"}
        )


def orders() -> None:
    load_row("orders")


def users() -> None:
    load_row("users")
