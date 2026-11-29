# Functions that make more than one request. Each request a function
# makes is a client of its own; the last helper sends one request twice,
# so it is one client.

import requests

API = "https://api.example.com"


def save_sprocket(sprocket):
    requests.post(f"{API}/sprockets", json=sprocket)
    requests.post(f"{API}/sprockets/{sprocket['id']}/notify")


def swap_gizmo(gizmo_id):
    gizmo = requests.get(f"{API}/gizmos/{gizmo_id}").json()
    return requests.put(f"{API}/gizmos/{gizmo_id}", json={**gizmo, "swapped": True})


def ping_doohickey():
    first = requests.post(f"{API}/doohickeys/ping")
    if first.ok:
        return first.status_code
    again = requests.post(f"{API}/doohickeys/ping")
    return again.status_code
