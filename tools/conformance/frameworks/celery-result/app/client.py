import os

import requests

BASE = os.environ.get("SHOP_URL", "http://localhost:8000")


def get_packed(order_id: str):
    response = requests.get(f"{BASE}/packed/{order_id}")
    if response.status_code == 500:
        return None
    return response.json()


def get_checked(order_id: str):
    response = requests.get(f"{BASE}/checked/{order_id}")
    if response.status_code == 409:
        return None
    return response.json()
