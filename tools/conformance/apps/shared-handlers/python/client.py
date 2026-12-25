import os

import httpx

from billing_sdk import billing
from parcels import read_parcel

BASE = os.environ.get("SHOP_URL", "http://localhost:8080")


# Two callers. Only the PUT sends the 422.
def read_order(response):
    if response.status_code == 422:
        return None

    return response.json()


def fetch_order(id: str):
    return read_order(httpx.get(f"{BASE}/orders/{id}"))


def rename_order(id: str, name: str):
    return read_order(httpx.put(f"{BASE}/orders/{id}", json={"name": name}))


# The caller tests a status of its own after the handler, and no route sends it.
def fetch_lines(id: str):
    response = httpx.get(f"{BASE}/orders/{id}/lines")
    lines = read_order(response)
    if response.status_code == 409:
        return []

    return lines


# Two callers, and neither route sends the 410.
def read_shipment(response):
    if response.status_code == 410:
        return None

    return response.json()


def fetch_shipment(id: str):
    return read_shipment(httpx.get(f"{BASE}/shipments/{id}"))


def move_shipment(id: str):
    return read_shipment(httpx.put(f"{BASE}/shipments/{id}"))


# The caller tests the same status as the handler does.
def cancel_shipment(id: str):
    response = httpx.delete(f"{BASE}/shipments/{id}")
    if response.status_code == 410:
        return "gone"

    return read_shipment(response)


# One caller.
def read_carrier(response):
    if response.status_code == 409:
        return None

    return response.json()


def fetch_carrier(id: str):
    return read_carrier(httpx.get(f"{BASE}/carriers/{id}"))


# The second caller sends its request through a library.
def read_invoice(response):
    if response.status_code == 402:
        return None

    return response.json()


def fetch_invoice(id: str):
    return read_invoice(httpx.get(f"{BASE}/invoices/{id}"))


def pay_invoice(id: str):
    return read_invoice(billing.send("POST", f"/invoices/{id}/pay"))


# Two handlers pass the response on to a third.
def read_reply(response):
    if response.status_code == 423:
        return None

    return response.json()


def read_payment(response):
    if response.status_code == 402:
        return None

    return read_reply(response)


def read_refund(response):
    if response.status_code == 409:
        return None

    return read_reply(response)


def fetch_payment(id: str):
    return read_payment(httpx.get(f"{BASE}/payments/{id}"))


def fetch_refund(id: str):
    return read_refund(httpx.get(f"{BASE}/refunds/{id}"))


def fetch_parcel(id: str):
    return read_parcel(httpx.get(f"{BASE}/parcels/{id}"))


# The helper sends the request and tests the status.
def get_return(path: str):
    response = httpx.get(f"{BASE}{path}")
    if response.status_code == 424:
        return None

    return response.json()


def fetch_return(id: str):
    return get_return(f"/returns/{id}")


def fetch_return_lines(id: str):
    return get_return(f"/returns/{id}/lines")
