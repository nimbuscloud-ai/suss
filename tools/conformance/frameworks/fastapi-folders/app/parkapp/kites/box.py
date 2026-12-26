from fastapi import APIRouter

router = APIRouter()


@router.get("/kites")
def list_kites():
    return {"kites": []}
