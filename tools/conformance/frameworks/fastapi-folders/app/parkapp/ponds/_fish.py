def setup(app):
    @app.get("/ponds/fish")
    def list_fish():
        return {"fish": []}
