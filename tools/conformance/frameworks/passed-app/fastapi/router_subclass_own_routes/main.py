from fastapi import FastAPI
from router_subclass_own_routes.routers import NotesRouter

app = FastAPI()


@app.get("/orders")
def orders():
    return []


app.include_router(NotesRouter())
