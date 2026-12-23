import os

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse

from .routers import feeds, keepers, stock, tanks, visits

ROUTERS = [
    (feeds.router, "/feeds"),
    (visits.router, "/visits"),
]

app = FastAPI()

app.include_router(tanks.router, prefix="/api")

for router, prefix in ROUTERS:
    app.include_router(router, prefix=prefix)

for module in (keepers, stock):
    app.include_router(module.router)


class PumpStopped(Exception):
    def __init__(self, name: str):
        self.name = name


@app.exception_handler(PumpStopped)
async def report_stopped_pump(request: Request, exc: PumpStopped):
    return JSONResponse(status_code=409, content={"message": f"{exc.name} stopped"})


@app.middleware("http")
async def close_for_cleaning(request: Request, call_next):
    if request.headers.get("x-cleaning"):
        return JSONResponse(status_code=503, content={"message": "Back at noon"})

    return await call_next(request)


@app.get("/")
async def welcome():
    return {"message": "Welcome to the aquarium"}


@app.get("/pumps/{name}")
async def read_pump(name: str):
    if name == "reef":
        raise PumpStopped(name=name)

    return {"name": name}


@app.get("/map")
async def show_map():
    return RedirectResponse("/")


@app.get("/shop", response_class=RedirectResponse, status_code=302)
async def show_shop():
    return "/"


@app.get("/tides")
async def read_tides():
    raise RuntimeError("The tide sensor is off")


if __name__ == "__main__":
    uvicorn.run(app, port=int(os.environ.get("PORT", "8000")))
