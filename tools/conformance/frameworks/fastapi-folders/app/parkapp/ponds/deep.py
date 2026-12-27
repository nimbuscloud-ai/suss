def setup(app):
    @app.get("/ponds/{pond_id}")
    def show_pond(pond_id: int):
        return {"id": pond_id}
