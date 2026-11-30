"""A parcel service whose routes each send one of the models' bodies.

Each route returns what its response model says, so a body compares with
the document by the model alone.
"""

from fastapi import FastAPI

from parcels.models import (
    AccessRead,
    DeliveryRead,
    KindRead,
    LiteralStatusRead,
    MaybeStatusRead,
    OwnerRead,
    PairRead,
    ParcelNote,
    ParcelRead,
    ParcelSummary,
    PriorityRead,
    SentParcelRead,
    ShadeRead,
    SpeedRead,
    StageRead,
    TagsRead,
)

app = FastAPI()


@app.get("/parcels", response_model=ParcelRead)
def read_parcel():
    pass


@app.get("/lost-parcels", response_model=ParcelRead)
def read_lost_parcel():
    pass


@app.get("/stages", response_model=StageRead)
def read_stage():
    pass


@app.get("/kinds", response_model=KindRead)
def read_kind():
    pass


@app.get("/priorities", response_model=PriorityRead)
def read_priority():
    pass


@app.get("/speeds", response_model=SpeedRead)
def read_speed():
    pass


@app.get("/deliveries", response_model=DeliveryRead)
def read_delivery():
    pass


@app.get("/access", response_model=AccessRead)
def read_access():
    pass


@app.get("/shades", response_model=ShadeRead)
def read_shade():
    pass


@app.get("/literal-statuses", response_model=LiteralStatusRead)
def read_literal_status():
    pass


@app.get("/sent-parcels", response_model=SentParcelRead)
def read_sent_parcel():
    pass


@app.get("/maybe-statuses", response_model=MaybeStatusRead)
def read_maybe_status():
    pass


@app.get("/summaries", response_model=ParcelSummary)
def read_summary():
    pass


@app.get("/notes", response_model=ParcelNote)
def read_note():
    pass


@app.get("/pairs", response_model=PairRead)
def read_pair():
    pass


@app.get("/owners", response_model=OwnerRead)
def read_owner():
    pass


@app.get("/tags", response_model=TagsRead)
def read_tags():
    pass
