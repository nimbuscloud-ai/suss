from fastapi import APIRouter, FastAPI
items = APIRouter()
@items.get("/items")
def read_items():
    return []

def create_pages(o):
    def mount_pages(app):
        @app.get("/notes")
        def notes():
            return {'ok': True}
        app.include_router(items, prefix="/api")
        @app.middleware("http")
        async def guard(request, call_next):
            return await call_next(request)
    return mount_pages
