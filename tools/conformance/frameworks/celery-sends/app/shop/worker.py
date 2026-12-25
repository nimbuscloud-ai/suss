from celery import Celery

celery_app = Celery(
    "shop",
    broker="memory://",
    backend="cache+memory://",
)
celery_app.conf.task_default_queue = "default"
