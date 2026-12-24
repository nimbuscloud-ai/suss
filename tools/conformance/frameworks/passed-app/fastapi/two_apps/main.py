from fastapi import FastAPI
from two_apps import pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


pages.mount_pages(app)
other = FastAPI()
pages.mount_pages(other)
