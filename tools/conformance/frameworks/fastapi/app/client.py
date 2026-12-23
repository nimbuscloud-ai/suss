"""The kiosk at the door, which reads everything the aquarium serves."""

import requests

STATION = {"x-station": "reef-desk"}


def welcome():
    response = requests.get("/")
    response.raise_for_status()
    return response.json()["message"]


def pump_name(name: str):
    response = requests.get(f"/pumps/{name}")
    if response.status_code == 409:
        return None

    response.raise_for_status()
    return response.json()["name"]


def open_map():
    response = requests.get("/map")
    response.raise_for_status()
    return response.url


def open_shop():
    response = requests.get("/shop")
    response.raise_for_status()
    return response.url


def tides():
    response = requests.get("/tides")
    if response.status_code == 500:
        return None

    response.raise_for_status()
    return response.text


def list_tanks():
    response = requests.get("/api/tanks/", headers=STATION)
    if response.status_code == 400:
        raise ValueError("unknown station")

    response.raise_for_status()
    return response.json()


def tank_name(tank_id: str):
    response = requests.get(f"/api/tanks/{tank_id}", headers=STATION)
    if response.status_code == 404:
        return None

    response.raise_for_status()
    return response.json()["name"]


def add_tank(name: str):
    response = requests.post("/api/tanks/", headers=STATION, json={"name": name})
    if response.status_code == 422:
        raise ValueError(response.json()["detail"])

    response.raise_for_status()
    return response.json()["name"]


def drain_tank(tank_id: str):
    response = requests.delete(f"/api/tanks/{tank_id}", headers=STATION)
    response.raise_for_status()
    return response.status_code == 204


def my_name(token: str):
    response = requests.get("/keepers/me", headers={"authorization": f"Bearer {token}"})
    if response.status_code == 401:
        return None

    if response.status_code == 403:
        raise ValueError("not a keeper")

    response.raise_for_status()
    return response.json()["name"]


def my_badge(token: str):
    response = requests.get(
        "/keepers/badge", headers={"authorization": f"Bearer {token}"}
    )
    if response.status_code == 401:
        return None

    response.raise_for_status()
    return response.json()["token"]


def keeper(keeper_id: int):
    response = requests.get(f"/keepers/{keeper_id}")
    response.raise_for_status()
    return response.json()["id"]


def list_stock(skip: int):
    response = requests.get("/stock/", params={"skip": skip})
    if response.status_code == 200:
        return response.json()

    raise ValueError("the stock list did not load")


def feeds_today():
    response = requests.get("/feeds/today")
    response.raise_for_status()
    return response.json()["feeds"]


def book_visit(people: int):
    response = requests.post("/visits/", params={"people": people})
    if response.status_code == 422:
        raise ValueError("how many people?")

    response.raise_for_status()
    return response.json()["people"]
