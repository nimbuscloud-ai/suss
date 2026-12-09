import logging

from fastapi import FastAPI, Request, Response

from lockers import Missing, Stuck, find, find_or_none, take

app = FastAPI()
log = logging.getLogger(__name__)


@app.exception_handler(Missing)
def on_missing(request: Request, error: Missing):
    return Response(status_code=404)


@app.exception_handler(Stuck)
def on_stuck(request: Request, error: Stuck):
    return Response(status_code=409)


@app.get("/uncaught/{id}")
def uncaught(request: Request):
    find(request.path_params["id"])
    return Response(status_code=200)


@app.get("/caught/{id}")
def caught(request: Request):
    try:
        find(request.path_params["id"])
    except Missing:
        return Response(status_code=204)
    return Response(status_code=200)


@app.get("/partly/{id}")
def partly(request: Request):
    try:
        take(request.path_params["id"])
    except Stuck:
        return Response(status_code=202)
    return Response(status_code=200)


@app.get("/again/{id}")
def again(request: Request):
    try:
        find(request.path_params["id"])
    except Missing:
        log.warning("missing locker")
        raise
    return Response(status_code=200)


@app.get("/through/{id}")
def through(request: Request):
    find_or_none(request.path_params["id"])
    return Response(status_code=200)
