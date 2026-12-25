from fastapi import APIRouter


class NotesRouter(APIRouter):
    def __init__(self):
        super().__init__()
        self.add_api_route("/notes", self.notes, methods=["GET"])

    def notes(self):
        return []
