from fastapi import FastAPI
from router_subclass_own_prefix.routers import ApiRouter

app = FastAPI()
router = ApiRouter(tags=["items"])


@app.get("/orders")
def orders():
    return []


@router.get("/items")
def items():
    return []


app.include_router(router)
