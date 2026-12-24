from fastapi import APIRouter, FastAPI
items = APIRouter()
@items.get("/items")
def read_items():
    return []

def notes():
    return {'ok': True}
def mount_pages(app):
    app.add_api_route("/notes", notes)
    app.include_router(items, prefix="/api")
