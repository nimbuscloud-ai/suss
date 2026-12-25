import os

import requests

BASE = os.environ.get("SHOP_URL", "http://localhost:8000")


# Each route can send a 401, and none of these handles it.
def get_open_orders():
    response = requests.get(f"{BASE}/orders/open")
    return response.json()


def get_open_notes():
    response = requests.get(f"{BASE}/notes/open")
    return response.json()


def get_open_drafts():
    response = requests.get(f"{BASE}/notes/drafts/open")
    return response.json()
