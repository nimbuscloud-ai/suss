from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def load_row(options: dict[str, str]) -> None:
    with engine.connect() as conn:
        conn.execute(
            text(f"SELECT id FROM {options['table']} WHERE id = :id"),
            {"id": "1"},
        )


def orders() -> None:
    load_row({"table": "orders"})


def users() -> None:
    load_row({"table": "users"})
