import importlib
import os
import pkgutil
from pathlib import Path

import uvicorn
from fastapi import FastAPI

from . import benches, gates, ponds
from .load import include_all

app = FastAPI()
HERE = os.path.dirname(os.path.abspath(__file__))


# 1. iter-modules: each module of a package, under its own name.
for found in pkgutil.iter_modules(benches.__path__):
    if found.name.startswith("_"):
        continue
    module = importlib.import_module(f"parkapp.benches.{found.name}")
    app.include_router(module.router, prefix=f"/benches/{found.name}")


# 2. in-a-function: a function in another file gets the app and the package.
include_all(app, gates)


# 3. listdir: the folder's files, with the ending cut off.
for file in sorted(os.listdir(os.path.join(HERE, "kites"))):
    if file.endswith(".py") and file != "__init__.py":
        module = importlib.import_module("parkapp.kites." + file[:-3])
        app.include_router(module.router, prefix="/air")


# 4. written-names: names in a list, and a prefix that each module has.
for name in ["tall", "small"]:
    module = importlib.import_module(f".lamps.{name}", package="parkapp")
    app.include_router(module.router, prefix=module.PREFIX)


# 5. setup-function: each module adds its routes to the app it gets.
for _, name, _ in pkgutil.walk_packages(ponds.__path__, ponds.__name__ + "."):
    if not name.split(".")[-1].startswith("_"):
        importlib.import_module(name).setup(app)


# 6. path-glob: the files that match a pattern, in a list of modules.
trails = [
    importlib.import_module(f"parkapp.trails.{file.stem}")
    for file in (Path(__file__).parent / "trails").glob("[a-z]*.py")
]
for trail in trails:
    app.include_router(trail.router)


# 7. from-the-environment: the folder's name isn't in the code.
stalls = os.environ["STALLS_FOLDER"]
for file in os.listdir(os.path.join(HERE, stalls)):
    if file.endswith(".py") and file != "__init__.py":
        module = importlib.import_module(f"parkapp.{stalls}.{file[:-3]}")
        app.include_router(module.router, prefix="/market")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
