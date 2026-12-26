from fastapi import APIRouter

router = APIRouter()


@router.post("/")
def add_bench():
    return {"added": True}
