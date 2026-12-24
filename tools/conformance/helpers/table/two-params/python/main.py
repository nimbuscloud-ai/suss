from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


def load_row(domain: str, kind: str) -> None:
    with engine.connect() as conn:
        conn.execute(
            text(f"SELECT id FROM {domain}_{kind} WHERE id = :id"), {"id": "1"}
        )


def order_items() -> None:
    load_row("orders", "items")


def user_events() -> None:
    load_row("users", "events")
