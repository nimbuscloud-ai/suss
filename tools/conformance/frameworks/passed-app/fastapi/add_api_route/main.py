from fastapi import FastAPI
from add_api_route import pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


pages.mount_pages(app)
