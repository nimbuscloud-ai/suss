import os

import uvicorn
from fastapi import APIRouter, Depends, FastAPI

from .routers import UserAPIRouter, current_user

orders = APIRouter(prefix="/orders", dependencies=[Depends(current_user)])


@orders.get("/open")
def open_orders():
    return []


notes = UserAPIRouter(prefix="/notes")


@notes.get("/open")
def open_notes():
    return []


drafts = APIRouter(prefix="/drafts")


@drafts.get("/open")
def open_drafts():
    return []


# A plain router inside the app's own one needs a user as well.
notes.include_router(drafts)

app = FastAPI()
app.include_router(orders)
app.include_router(notes)

if __name__ == "__main__":
    uvicorn.run(app, port=int(os.environ.get("PORT", "8000")), log_level="critical")
