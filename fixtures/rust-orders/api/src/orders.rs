use axum::extract::Path;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
struct Order {
    id: u64,
    total: u32,
}

#[derive(Deserialize)]
struct NewOrder {
    total: u32,
}

enum OrderError {
    Missing,
    Refused,
}

impl IntoResponse for OrderError {
    fn into_response(self) -> Response {
        match self {
            OrderError::Missing => StatusCode::NOT_FOUND.into_response(),
            OrderError::Refused => StatusCode::CONFLICT.into_response(),
        }
    }
}

pub fn router() -> Router {
    Router::new()
        .route("/", get(list).post(create))
        .route("/{id}", get(show))
}

async fn list() -> Json<Vec<Order>> {
    Json(vec![])
}

async fn show(Path(id): Path<u64>) -> Result<Json<Order>, OrderError> {
    if id == 0 {
        return Err(OrderError::Missing);
    }
    Ok(Json(Order { id, total: 12 }))
}

async fn create(Json(order): Json<NewOrder>) -> Result<(StatusCode, Json<Order>), OrderError> {
    if order.total == 0 {
        return Err(OrderError::Refused);
    }
    Ok((StatusCode::CREATED, Json(Order { id: 1, total: order.total })))
}
