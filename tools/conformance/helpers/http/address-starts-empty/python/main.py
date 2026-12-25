import httpx

BASE = "http://127.0.0.1:18765"


def orders(ready: bool):
    url = None
    if ready:
        url = f"{BASE}/orders"
    if url:
        return httpx.get(url)
    return None
