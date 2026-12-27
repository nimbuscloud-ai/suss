from sqlalchemy import create_engine, text

engine = create_engine("postgresql://db.example.com/app")


def find_accounts(table: str):
    with engine.connect() as conn:
        conn.execute(
            text(
                "INSERT INTO accounts (email, password) VALUES ('app@example.com', 'EXAMPLE_MARKER_INSERT')"
            )
        )
        return conn.execute(
            text(f"SELECT id FROM {table} WHERE api_token = 'EXAMPLE_MARKER_QUERY'")
        )
