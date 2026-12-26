mod orders;

use axum::Router;

pub fn app() -> Router {
    Router::new().nest("/orders", orders::router())
}

#[tokio::main]
async fn main() {
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await.unwrap();
    axum::serve(listener, app()).await.unwrap();
}
