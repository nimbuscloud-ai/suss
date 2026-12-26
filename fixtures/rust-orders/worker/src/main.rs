use reqwest::{Client, StatusCode};
use serde::Deserialize;

const ORDERS: &str = "http://orders:8080";

#[derive(Deserialize)]
struct Order {
    id: u64,
    total: u32,
}

/// Nothing here expects the 404 for an order that isn't there.
async fn total_of(client: &Client, id: u64) -> Result<u32, reqwest::Error> {
    let order: Order = client
        .get(format!("{ORDERS}/orders/{id}"))
        .send()
        .await?
        .json()
        .await?;
    Ok(order.total)
}

async fn place(client: &Client, total: u32) -> Result<Option<u64>, reqwest::Error> {
    let reply = client
        .post(format!("{ORDERS}/orders"))
        .json(&serde_json::json!({ "total": total }))
        .send()
        .await?;
    if reply.status() == StatusCode::CONFLICT {
        return Ok(None);
    }
    let order: Order = reply.error_for_status()?.json().await?;
    Ok(Some(order.id))
}

#[tokio::main]
async fn main() -> Result<(), reqwest::Error> {
    let client = Client::new();
    if let Some(id) = place(&client, 12).await? {
        println!("{}", total_of(&client, id).await?);
    }
    Ok(())
}
