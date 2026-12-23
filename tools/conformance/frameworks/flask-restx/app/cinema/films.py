from flask_restx import Namespace, Resource, fields

api = Namespace("films", description="What is showing")

film = api.model(
    "Film",
    {
        "id": fields.Integer(readonly=True),
        "title": fields.String(required=True),
    },
)

FILMS = [{"id": 1, "title": "Metropolis"}]


@api.route("/", "/all")
class FilmList(Resource):
    def get(self):
        return FILMS

    @api.expect(film, validate=True)
    @api.marshal_with(film, code=201)
    def post(self):
        return {"id": 2, "title": api.payload["title"]}, 201


@api.route("/<int:film_id>")
@api.response(404, "No such film")
class Film(Resource):
    @api.marshal_with(film)
    def get(self, film_id):
        if film_id != 1:
            api.abort(404, "No such film")

        return {"id": film_id, "title": "Metropolis"}

    @api.expect(film)
    def put(self, film_id):
        return {"id": film_id, "title": api.payload["title"]}

    def delete(self, film_id):
        return "", 204
