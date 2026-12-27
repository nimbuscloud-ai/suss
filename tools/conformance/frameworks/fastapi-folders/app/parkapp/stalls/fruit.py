from fastapi import APIRouter

router = APIRouter()


@router.get("/stalls")
def list_stalls():
    return {"stalls": []}
