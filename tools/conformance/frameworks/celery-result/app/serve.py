# Runs the app and a Celery worker in one process, because the broker and
# the results are in memory.
import os

import uvicorn
from celery.contrib.testing.worker import start_worker

from shop.main import app
from shop.tasks import celery_app

with start_worker(celery_app, perform_ping_check=False, loglevel="CRITICAL"):
    uvicorn.run(app, port=int(os.environ["PORT"]), log_level="critical")
