"""Starts every form on one port, to record what flask-restx sends.

A request for /api_subclass/0/orders goes to the app of api_subclass, as
/orders. suss doesn't read this file.
"""

import importlib
import os
from pathlib import Path
from wsgiref.simple_server import make_server

FORMS = [main.parent.name for main in Path(__file__).parent.glob("*/main.py")]
APPS = {form: importlib.import_module(f"{form}.main").app for form in FORMS}


def dispatch(environ, start_response):
    _, form, _place, *rest = environ["PATH_INFO"].split("/")
    environ["PATH_INFO"] = "/" + "/".join(rest)
    return APPS[form](environ, start_response)


make_server("127.0.0.1", int(os.environ["PORT"]), dispatch).serve_forever()
