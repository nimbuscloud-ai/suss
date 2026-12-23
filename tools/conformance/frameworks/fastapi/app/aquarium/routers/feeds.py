from fastapi import APIRouter

router = APIRouter()


@router.get("/today")
async def feeds_today():
    return {"feeds": ["10:00", "15:00"]}
