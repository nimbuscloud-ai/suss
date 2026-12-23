import httpx


def fetch_user(name):
    response = httpx.get(f"/users/{name}")
    if response.status_code == 200:
        return response.json()
    return None


def fetch_user_name(name):
    response = httpx.get(f"/users/{name}")
    return response.json()["name"]


def fetch_order_total(order_id):
    response = httpx.get(f"/orders/{order_id}")
    if response.status_code == 404:
        return None
    return response.json()["total"]


def create_cart(name):
    response = httpx.post(f"/carts/{name}")
    if response.status_code == 201:
        return response.json()["cart"]
    return None
