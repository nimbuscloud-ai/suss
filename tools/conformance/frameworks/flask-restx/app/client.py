"""The box office screens."""

import requests


def list_films():
    response = requests.get("/api/v1/films/")
    response.raise_for_status()
    return response.json()


def list_all_films():
    response = requests.get("/api/v1/films/all")
    response.raise_for_status()
    return response.json()


def add_film(title: str):
    response = requests.post("/api/v1/films/", json={"title": title})
    if response.status_code == 400:
        raise ValueError("a film needs a title")

    response.raise_for_status()
    return response.json()["id"]


def import_film(title: str):
    response = requests.post("/api/v1/films/all", json={"title": title})
    if response.status_code == 400:
        raise ValueError("a film needs a title")

    response.raise_for_status()
    return response.json()["id"]


def film_title(film_id: int):
    response = requests.get(f"/api/v1/films/{film_id}")
    if response.status_code == 404:
        return None

    response.raise_for_status()
    return response.json()["title"]


def rename_film(film_id: int, title: str):
    response = requests.put(f"/api/v1/films/{film_id}", json={"title": title})
    response.raise_for_status()
    return response.json()["title"]


def remove_film(film_id: int):
    response = requests.delete(f"/api/v1/films/{film_id}")
    response.raise_for_status()
    return response.status_code == 204


def seats(number: int):
    response = requests.get(f"/api/v1/rooms/{number}")
    response.raise_for_status()
    return response.json()["seats"]


def is_up():
    response = requests.get("/api/v1/health")
    response.raise_for_status()
    return response.json()["ok"]


def is_up_for_the_balancer():
    response = requests.get("/api/v1/healthz")
    response.raise_for_status()
    return response.json()["ok"]


def box_office_open():
    response = requests.get("/api/v1/box-office")
    response.raise_for_status()
    return response.json()["open"]


def snack_bar_open():
    response = requests.get("/api/v1/snack-bar")
    response.raise_for_status()
    return response.json()["open"]


def list_tickets():
    response = requests.get("/kiosk/tickets/")
    response.raise_for_status()
    return response.json()["tickets"]


def sell_ticket():
    response = requests.post("/kiosk/tickets/")
    response.raise_for_status()
    return response.json()["ticket"]


def find_ticket(ticket_id: str):
    response = requests.get(f"/kiosk/tickets/{ticket_id}")
    if response.status_code == 404:
        return None

    response.raise_for_status()
    return response.json()["ticket"]


def open_passes():
    response = requests.get("/kiosk/passes")
    response.raise_for_status()
    return response.url
