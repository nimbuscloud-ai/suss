from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..dependencies import check_station

router = APIRouter(
    prefix="/tanks",
    tags=["tanks"],
    dependencies=[Depends(check_station)],
)

TANKS = {"reef": {"name": "Reef"}, "kelp": {"name": "Kelp forest"}}


class Tank(BaseModel):
    name: str
    litres: int | None = None


@router.get("/")
async def list_tanks():
    return TANKS


@router.get("/{tank_id}")
async def read_tank(tank_id: str):
    if tank_id not in TANKS:
        raise HTTPException(status_code=404, detail="No such tank")

    return {"id": tank_id, "name": TANKS[tank_id]["name"]}


@router.post("/", status_code=201)
async def add_tank(tank: Tank) -> Tank:
    return tank


@router.delete("/{tank_id}", status_code=204)
async def drain_tank(tank_id: str):
    TANKS.pop(tank_id, None)
