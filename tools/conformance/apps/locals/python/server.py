import random

from fastapi import FastAPI

app = FastAPI()


def is_paid() -> bool:
    return random.random() > 0.5


def load_parts() -> list[str]:
    return str(random.random()).split(".")


@app.get("/once")
def once():
    status = "pending"
    return {"status": status}


@app.get("/overwritten")
def overwritten():
    status = "pending"
    status = "done"
    return {"status": status}


@app.get("/branch")
def branch():
    status = "pending"
    if is_paid():
        status = "done"
    return {"status": status}


@app.get("/either")
def either():
    status = "pending"
    if is_paid():
        status = "done"
    else:
        status = "open"
    return {"status": status}


@app.get("/nowhere")
def nowhere():
    if is_paid():
        status = "done"
    else:
        status = "open"
    return {"status": status}


@app.get("/later")
def later():
    status = "pending"
    answer = {"status": status}
    status = "done"
    return answer


@app.get("/pattern")
def pattern():
    status, note = ["pending", "none"]
    if is_paid():
        status = "done"
    return {"status": status, "note": note}


@app.get("/parameter")
def parameter():
    return {"status": status_of("pending", is_paid())}


def status_of(status: str, paid: bool) -> str:
    if paid:
        status = "done"
    return status


@app.get("/counter")
def counter():
    total = 0
    for _part in load_parts():
        total += 1
    return {"total": total}


@app.get("/flag")
def flag():
    found = False
    for part in load_parts():
        if part == "x":
            found = True
    return {"found": found}


@app.get("/list")
def list_rows():
    rows: list[str] = []
    if is_paid():
        rows = ["first"]
    return {"rows": rows}
