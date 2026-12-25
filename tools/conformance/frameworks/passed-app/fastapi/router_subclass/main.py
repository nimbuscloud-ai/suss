from fastapi import FastAPI
from router_subclass.routers import ShopRouter

app = FastAPI()
router = ShopRouter()


@app.get("/orders")
def orders():
    return []


@router.get("/notes")
def notes():
    return []


app.include_router(router)
