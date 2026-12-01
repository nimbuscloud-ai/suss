import asyncio

from fastapi import FastAPI, HTTPException, Request, Response
from lockers import Missing, Stuck, find, open_locker, search

app = FastAPI()
lock = asyncio.Lock()


class Lost(Exception):
    pass


@app.exception_handler(Lost)
def on_lost(request: Request, error: Lost):
    return Response(status_code=410)


@app.get("/caught/{id}")
def caught(request: Request):
    try:
        find(request.path_params["id"])
    except Missing:
        raise HTTPException(404)
    return Response(status_code=200)


@app.get("/caught-all/{id}")
def caught_all(request: Request):
    try:
        find(request.path_params["id"])
        return Response(status_code=200)
    except Stuck:
        raise HTTPException(409)


@app.get("/implicit/{id}")
def implicit(request: Request):
    try:
        find(request.path_params["id"])
    except Stuck:
        raise HTTPException(409)
    return Response(status_code=200)


@app.get("/each-class/{id}")
def each_class(request: Request):
    try:
        find(request.path_params["id"])
    except Missing:
        raise HTTPException(404)
    except Stuck:
        raise HTTPException(409)
    return Response(status_code=200)


@app.get("/else/{id}")
def otherwise(request: Request):
    try:
        found = find(request.path_params["id"])
    except Missing:
        raise HTTPException(404)
    else:
        if found.taken:
            raise HTTPException(409)
        return Response(status_code=201)


@app.get("/another/{id}")
def another(request: Request):
    try:
        find(request.path_params["id"])
        return Response(status_code=200)
    except Missing:
        raise Lost()


@app.get("/nested/{id}")
def nested(request: Request):
    try:
        try:
            find(request.path_params["id"])
        except Missing:
            raise HTTPException(404)
        open_locker(request.path_params["id"])
        return Response(status_code=200)
    except Stuck:
        raise HTTPException(409)


@app.get("/again/{id}")
def again(request: Request):
    try:
        try:
            find(request.path_params["id"])
        except Missing:
            raise
        return Response(status_code=200)
    except Missing:
        raise HTTPException(404)


@app.get("/cleanup/{id}")
def cleanup(request: Request):
    try:
        find(request.path_params["id"])
        return Response(status_code=200)
    except Missing:
        raise HTTPException(404)
    finally:
        print("closed")


@app.get("/overridden/{id}")
def overridden(request: Request):
    try:
        find(request.path_params["id"])
        return Response(status_code=200)
    except Missing:
        raise HTTPException(404)
    finally:
        return Response(status_code=202)


@app.get("/assigned/{id}")
def assigned(request: Request):
    try:
        found = find(request.path_params["id"])
    except Missing:
        raise HTTPException(404)
    print(found)
    return Response(status_code=201)


@app.get("/inline/{id}")
def inline(request: Request):
    try:
        open_locker(request.path_params["id"])
    except Stuck:
        raise HTTPException(409)
    return Response(status_code=201)


@app.get("/loop/{id}")
def loop(request: Request):
    for one in search(request.path_params["id"]):
        try:
            open_locker(one)
        except Stuck:
            raise HTTPException(409)
    return Response(status_code=200)


@app.get("/or/{id}")
def or_missing(request: Request):
    found = search(request.path_params["id"])
    if not found:
        raise HTTPException(404)
    return Response(status_code=201)


@app.get("/and/{id}")
def and_missing(request: Request):
    if not search(request.path_params["id"]):
        raise HTTPException(404)
    return Response(status_code=200)


@app.get("/either/{id}")
def either(request: Request):
    if search(request.path_params["id"]):
        return Response(status_code=200)
    else:
        raise HTTPException(404)


@app.get("/opened/{id}")
def opened(request: Request):
    with open("lockers.txt") as lockers:
        if request.path_params["id"] not in lockers.read():
            raise HTTPException(404)
        return Response(status_code=200)


@app.get("/locked/{id}")
async def locked(request: Request):
    async with lock:
        if not search(request.path_params["id"]):
            raise HTTPException(404)
    return Response(status_code=200)


@app.get("/searched/{id}")
def searched(request: Request):
    for one in search(request.path_params["id"]):
        if not one.taken:
            break
    else:
        raise HTTPException(404)
    return Response(status_code=200)


@app.get("/grouped/{id}")
def grouped(request: Request):
    missing = False
    stuck = False
    try:
        find(request.path_params["id"])
    except* Missing:
        missing = True
    except* Stuck:
        stuck = True
    if missing:
        raise HTTPException(404)
    if stuck:
        raise HTTPException(409)
    return Response(status_code=200)
