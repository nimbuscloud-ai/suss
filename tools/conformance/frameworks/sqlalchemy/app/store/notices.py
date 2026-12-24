from store.worker import celery_app


@celery_app.task(name="store.parcel_saved")
def parcel_saved(parcel_id: int) -> None:
    return None


@celery_app.task(name="store.parcel_committed")
def parcel_committed() -> None:
    return None
