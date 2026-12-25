import httpx

BASE = "http://127.0.0.1:18765"


def unwrap(response: httpx.Response):
    response.read()
    response.payload = response.json()


client = httpx.Client(base_url=BASE, event_hooks={"response": [unwrap]})


def orders():
    res = client.get("/orders")
    return {"orderId": res.payload["orderId"], "total": res.payload["total"]}


def users():
    res = client.get("/users")
    return {"userId": res.payload["userId"], "email": res.payload["email"]}
