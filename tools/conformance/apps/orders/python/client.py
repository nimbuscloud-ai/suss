import os

import httpx

BASE = os.environ.get("ORDERS_URL", "http://localhost:8080")


def create_order(quantity: int) -> int | None:
    response = httpx.post(f"{BASE}/orders", json={"quantity": quantity})
    if response.status_code == 400:
        return None
    if response.status_code == 201:
        return response.json()["quantity"]
    raise RuntimeError(f"unexpected status {response.status_code}")


def fetch_order(order_id: str) -> int | None:
    response = httpx.get(f"{BASE}/orders/{order_id}")
    if response.status_code == 404:
        return None
    return response.json()["quantity"]


def place_order(quantity: int, express: bool) -> str:
    path = "/orders/express" if express else "/orders"
    response = httpx.post(f"{BASE}{path}", json={"quantity": quantity})
    if response.status_code != 201:
        raise RuntimeError(f"unexpected status {response.status_code}")
    return response.json()["id"]


def order_exists(order_id: str) -> bool:
    response = httpx.head(f"/orders/{order_id}")
    return response.is_success
