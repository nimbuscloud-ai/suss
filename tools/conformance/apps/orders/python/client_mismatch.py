import os

import httpx

BASE = os.environ.get("ORDERS_URL", "http://localhost:8080")


def create_order(quantity: int) -> int | None:
    response = httpx.post(f"{BASE}/orders", json={"quantity": quantity})
    if response.status_code == 400:
        return None
    if response.status_code == 201:
        return response.json()["qty"]
    raise RuntimeError(f"unexpected status {response.status_code}")
