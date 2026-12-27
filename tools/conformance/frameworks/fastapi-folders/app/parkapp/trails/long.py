from fastapi import APIRouter

router = APIRouter()


@router.get("/trails")
def list_trails():
    return {"trails": []}
