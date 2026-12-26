import os

import httpx

BASE = os.environ.get("PAGES_URL", "http://localhost:8080")


# The loop reads `cursor` after its body, so the path that raises doesn't.
def fetch_events():
    items = []
    cursor = ""
    while True:
        response = httpx.get(f"{BASE}/events", headers={"cursor": cursor})
        data = response.json()
        if response.status_code == 503:
            raise RuntimeError(data["error"])

        items.extend(data["items"])
        cursor = data["next"]
        if not cursor:
            break

    return items


# The server sends `page: null` on the last page.
def fetch_messages(load):
    response = httpx.get(f"{BASE}/messages")
    data = response.json()
    if response.status_code == 503:
        raise RuntimeError(data["error"])

    page = data["page"]
    cursor = page["next"] if page else None
    if cursor:
        load(cursor)

    return data["items"]


# One name has a value from the first response, then one from the second.
def fetch_archive():
    value = ""
    report = httpx.get(f"{BASE}/reports")
    first = report.json()
    if report.status_code == 503:
        raise RuntimeError(first["error"])

    value = first["archive"]
    archive = httpx.get(f"{BASE}/archives", headers={"cursor": value})
    second = archive.json()
    if archive.status_code == 503:
        raise RuntimeError(second["reason"])

    value = second["total"]
    return value


# Both responses, and both bodies, have the same name.
def fetch_limits():
    response = httpx.get(f"{BASE}/accounts")
    data = response.json()
    response = httpx.get(f"{BASE}/limits", headers={"region": data["region"]})
    data = response.json()
    return data["limit"]
