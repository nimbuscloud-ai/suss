from fastapi import FastAPI
from keyword_argument import pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


pages.mount_pages(app=app)
