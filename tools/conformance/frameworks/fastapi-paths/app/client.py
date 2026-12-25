import os

import requests


def get_health():
    response = requests.get("/health")
    return response.json()


def get_page_home():
    response = requests.get("/pages/home")
    return response.json()


def get_page_about():
    response = requests.get("/pages/about")
    return response.json()


# Every route add_page registers starts with /pages, so /page is never served.
def get_bad_page():
    response = requests.get("/page")
    return response.json()


def post_package_reports():
    response = requests.post("/pkg/reports")
    return response.json()


def get_mounted_items():
    response = requests.get("/v2/items")
    return response.json()


def get_area_orders():
    area = os.getenv("AREA")
    response = requests.get(f"/api/{area}/orders")
    return response.json()


# No route ends in /lines, whatever AREA is set to.
def get_area_lines():
    area = os.getenv("AREA")
    response = requests.get(f"/api/{area}/lines")
    return response.json()


def get_region_stock():
    response = requests.get(f'/by-key/{os.environ["REGION"]}/stock')
    return response.json()
