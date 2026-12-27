# Routes that test one name twice and write in between, or don't, and two
# that write in the arms of a match. The same routes are written in
# TypeScript and Ruby beside this fixture.

import requests
from fastapi import Depends, FastAPI, HTTPException, Response
from sqlmodel import Field, Session, SQLModel

from app.items import Audit, get_session

app = FastAPI()


class Lock(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    owner: str


class Queue:
    owner: str | None = None


queue = Queue()


def next_owner() -> str | None:
    return requests.get("https://owners.example.com/next").json()


def refresh() -> None:
    queue.owner = next_owner()


@app.post("/locks/local", status_code=201)
def take_local(owner: str | None = None, session: Session = Depends(get_session)):
    if owner:
        raise HTTPException(status_code=409, detail="taken")
    owner = next_owner()
    if owner:
        session.add(Lock(owner=owner))
    return {"ok": True}


@app.post("/locks/captured", status_code=201)
def take_captured(owner: str | None = None, session: Session = Depends(get_session)):
    def take():
        nonlocal owner
        owner = next_owner()

    if owner:
        raise HTTPException(status_code=409, detail="taken")
    take()
    if owner:
        session.add(Lock(owner=owner))
    return {"ok": True}


@app.post("/locks/field", status_code=201)
def take_field(session: Session = Depends(get_session)):
    if queue.owner:
        raise HTTPException(status_code=409, detail="taken")
    refresh()
    if queue.owner:
        session.add(Lock(owner=queue.owner))
    return {"ok": True}


@app.post("/locks/kept", status_code=201)
def take_kept(owner: str | None = None, session: Session = Depends(get_session)):
    if owner:
        raise HTTPException(status_code=409, detail="taken")
    refresh()
    if owner:
        session.add(Lock(owner=owner))
    return {"ok": True}


@app.post("/locks/arms")
def take_arms(kind: str, owner: str, session: Session = Depends(get_session)):
    match kind:
        case "shared":
            session.add(Lock(owner="everyone"))
            return Response(status_code=201)
        case "own":
            session.add(Lock(owner=owner))
            return Response(status_code=202)
    return Response(status_code=400)


@app.post("/locks/rounds", status_code=201)
def take_rounds(kinds: list[str], owner: str, session: Session = Depends(get_session)):
    for kind in kinds:
        match kind:
            case "shared":
                session.add(Audit(action="shared"))
            case "own":
                session.add(Lock(owner=owner))
                break
    return {"ok": True}
