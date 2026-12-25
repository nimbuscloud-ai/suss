import httpx

BASE = "http://127.0.0.1:18765"


def get_json(path: str):
    response = httpx.get(f"{BASE}{path}")
    return {"data": response.json(), "status": response.status_code}


def orders():
    result = get_json("/orders")
    if result["status"] == 404:
        return None
    order = result["data"]
    return {"orderId": order["orderId"], "total": order["total"]}


def users():
    result = get_json("/users")
    if result["status"] == 404:
        return None
    user = result["data"]
    return {"userId": user["userId"], "email": user["email"]}
