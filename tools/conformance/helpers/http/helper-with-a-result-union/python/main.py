import httpx

BASE = "http://127.0.0.1:18765"


def safe_get(path: str):
    try:
        response = httpx.get(f"{BASE}{path}")
        return {"ok": True, "response": response}
    except httpx.HTTPError as error:
        return {"ok": False, "error": error}


def orders():
    result = safe_get("/orders")
    if not result["ok"]:
        return None if result["error"] else None
    if result["response"].status_code == 404:
        return None
    body = result["response"].json()
    return {"orderId": body["orderId"], "total": body["total"]}


def users():
    result = safe_get("/users")
    if not result["ok"]:
        return None if result["error"] else None
    if result["response"].status_code == 404:
        return None
    body = result["response"].json()
    return {"userId": body["userId"], "email": body["email"]}
