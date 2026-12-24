from celery import Celery

celery_app = Celery("store", broker="memory://")
