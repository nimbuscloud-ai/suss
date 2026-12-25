import httpx

BASE = "http://127.0.0.1:18765"


def unwrap(response: httpx.Response):
    response.read()
    response.payload = response.json()


client = httpx.Client(base_url=BASE, event_hooks={"response": [unwrap]})


def load_item(flag: bool):
    if flag:
        method = "POST"
        url = "/admin/orders"
    else:
        method = "GET"
        url = "/orders"
    res = client.request(method, url)
    return {"orderId": res.payload["orderId"], "status": res.payload["status"]}
