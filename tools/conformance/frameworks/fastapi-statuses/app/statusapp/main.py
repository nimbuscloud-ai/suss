import os
from contextlib import contextmanager, suppress

import uvicorn
from fastapi import FastAPI, HTTPException

app = FastAPI()
ROWS = {1: "a"}


def missing():
    raise HTTPException(status_code=404)


@contextmanager
def swallow():
    try:
        yield
    except HTTPException:
        pass


@app.get("/or-call/{id}")
def or_call(id: int):
    row = ROWS.get(id) or missing()
    return {"row": row}


@app.get("/in-list/{id}")
def in_list(id: int):
    rows = [ROWS.get(one) or missing() for one in [id]]
    return {"rows": rows}


@app.get("/for-else/{id}")
def for_else(id: int):
    for key in ROWS:
        if key == id:
            break
    else:
        raise HTTPException(status_code=404)
    return {"id": id}


@app.get("/while-true/{id}")
def while_true(id: int):
    tries = 0
    while True:
        tries += 1
        if tries == id:
            break
        if tries > 3:
            raise HTTPException(status_code=503)
    return {"tries": tries}


@app.get("/with-suppress/{id}")
def with_suppress(id: int):
    with suppress(HTTPException):
        raise HTTPException(status_code=404)
    return {"id": id}


@app.get("/own-manager/{id}")
def own_manager(id: int):
    with swallow():
        raise HTTPException(status_code=404)
    return {"id": id}


@app.get("/finally-return/{id}")
def finally_return(id: int):
    try:
        raise HTTPException(status_code=404)
    finally:
        return {"id": id}


@app.get("/try-else/{id}")
def try_else(id: int):
    try:
        ROWS[id]
    except KeyError:
        raise HTTPException(status_code=404)
    else:
        raise HTTPException(status_code=409)


@app.get("/raise-again/{id}")
def raise_again(id: int):
    try:
        if id == 1:
            raise HTTPException(status_code=404)
        raise ValueError("no")
    except ValueError:
        raise HTTPException(status_code=422)
    except HTTPException as error:
        kept = error
    raise kept


@app.get("/two-arms/{id}")
def two_arms(id: int):
    if id == 1:
        code = 404
    else:
        code = 410
    raise HTTPException(status_code=code)


@app.get("/choice/{id}")
def choice(id: int):
    code = 404 if id == 1 else 410
    raise HTTPException(status_code=code)


@app.get("/changed-in-arm/{id}")
def changed_in_arm(id: int):
    code = 404
    if id == 1:
        code = 410
    raise HTTPException(status_code=code)


@app.get("/changed-in-loop/{id}")
def changed_in_loop(id: int):
    code = 404
    for key in ROWS:
        if key == id:
            code = 409
    raise HTTPException(status_code=code)


@app.get("/match/{id}")
def match_arms(id: int):
    match id:
        case 1:
            code = 404
        case 2:
            code = 409
        case _:
            code = 410
    raise HTTPException(status_code=code)


@app.get("/nonlocal/{id}")
def nonlocal_write(id: int):
    code = 404

    def change():
        nonlocal code
        code = 409

    if id == 1:
        change()
    raise HTTPException(status_code=code)


@app.get("/unpacked/{id}")
def unpacked(id: int):
    code, why = 409, "taken"
    raise HTTPException(status_code=code, detail=why)


@app.get("/two-targets/{id}")
def two_targets(id: int):
    first = second = 409
    raise HTTPException(status_code=second, detail=str(first))


@app.get("/or-default/{id}")
def or_default(id: int, code: int = 0):
    code = code or 409
    raise HTTPException(status_code=409 if code == 409 else 410)


@app.get("/walrus/{id}")
def walrus(id: int):
    if (code := 404 if id == 1 else 410) == 404:
        raise HTTPException(status_code=code)
    raise HTTPException(status_code=code)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
