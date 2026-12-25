import httpx

BASE = "http://127.0.0.1:18765"


def create_load(path: str):
    def load():
        return httpx.get(f"{BASE}{path}")

    return load


orders = create_load("/orders")
users = create_load("/users")
