from fastapi import APIRouter

router = APIRouter()
PREFIX = "/dim"


@router.get("/lamps")
def list_dim_lamps():
    return {"lamps": []}
