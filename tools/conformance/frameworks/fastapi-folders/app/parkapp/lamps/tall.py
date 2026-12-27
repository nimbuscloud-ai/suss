from fastapi import APIRouter

router = APIRouter()
PREFIX = "/lit"


@router.get("/lamps")
def list_lamps():
    return {"lamps": []}
