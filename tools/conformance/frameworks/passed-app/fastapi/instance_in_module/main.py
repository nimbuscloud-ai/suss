from fastapi import FastAPI
from instance_in_module.pages import spa

app = FastAPI()


@app.get("/orders")
def orders():
    return []


spa.mount(app)
