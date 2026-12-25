from celery import Celery

celery_app = Celery("shop", broker="memory://")
celery_app.conf.task_routes = {"orders.*": {"queue": "shipping"}}
