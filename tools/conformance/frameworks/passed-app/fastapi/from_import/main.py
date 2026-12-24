from fastapi import FastAPI
from from_import.pages import mount_pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


mount_pages(app)
