from fastapi import APIRouter

router = APIRouter()


@router.get("/drafts")
def show_drafts():
    return {"drafts": []}
