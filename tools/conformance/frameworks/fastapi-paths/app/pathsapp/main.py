import os

import uvicorn
from fastapi import APIRouter, FastAPI
from path_defs import PATHS

app = FastAPI()


def add_page(target: FastAPI, name: str):
    @target.get(f"/pages{name}")
    def read_page():
        return {"page": name}


@app.get("/health")
def health():
    return {"ok": True}


# helper-builds-path: two callers pass different suffixes.
add_page(app, "/home")
add_page(app, "/about")


# path-from-missing-package: path constant imported from an external package.
@app.post(PATHS["reports"])
def package_reports():
    return {"reports": []}


# prefix-from-environment: router mounted at a prefix from an environment variable.
settings = {"base": os.environ["MOUNT_BASE"]}
mounted = APIRouter()


@mounted.get("/items")
def mounted_items():
    return {"items": []}


app.include_router(mounted, prefix=settings["base"])


# environment-in-call: route matched when AREA is "sales/eu".
@app.get("/api/sales/eu/orders")
def area_orders():
    return {"orders": []}


# environment-by-key: route matched when REGION is "west".
@app.get("/by-key/west/stock")
def region_stock():
    return {"stock": []}


if __name__ == "__main__":
    uvicorn.run(app, port=int(os.environ.get("PORT", "8000")), log_level="critical")
