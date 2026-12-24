import httpx

BASE = "http://127.0.0.1:18765"


def request(method: str, path: str):
    return httpx.request(method, f"{BASE}{path}")


def create_order():
    return request("POST", "/orders")


def delete_order():
    return request("DELETE", "/orders/1")
