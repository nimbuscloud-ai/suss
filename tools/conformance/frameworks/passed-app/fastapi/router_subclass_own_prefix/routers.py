from fastapi import APIRouter


class ApiRouter(APIRouter):
    def __init__(self, **kwargs):
        super().__init__(prefix="/api", **kwargs)
