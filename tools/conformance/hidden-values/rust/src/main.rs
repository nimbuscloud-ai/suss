use reqwest::{header::AUTHORIZATION, Client, StatusCode};
use serde::Deserialize;

const API_TOKEN: &str = "EXAMPLE_MARKER_CONSTANT";

#[derive(Deserialize)]
struct Order {
    total: u32,
}

async fn by_header(client: &Client) -> Result<u32, reqwest::Error> {
    let order: Order = client
        .get("https://api.example.com/orders/1")
        .header("x-api-key", "EXAMPLE_MARKER_HEADER")
        .header(AUTHORIZATION, "Bearer EXAMPLE_MARKER_BEARER")
        .send()
        .await?
        .json()
        .await?;
    Ok(order.total)
}

async fn by_url(client: &Client) -> Result<u32, reqwest::Error> {
    let order: Order = client
        .get("https://app:EXAMPLE_MARKER_URL_PASS@api.example.com/orders/2?api_key=EXAMPLE_MARKER_URL_QUERY")
        .send()
        .await?
        .json()
        .await?;
    Ok(order.total)
}

async fn by_method(client: &Client) -> Result<bool, reqwest::Error> {
    let sent = client
        .post("https://api.example.com/orders")
        .bearer_auth("EXAMPLE_MARKER_BEARER_AUTH")
        .basic_auth("app", Some("EXAMPLE_MARKER_BASIC_AUTH"))
        .query(&[("api_key", "EXAMPLE_MARKER_PAIR_1")])
        .send()
        .await?;
    if sent.status() == StatusCode::NOT_FOUND {
        return Ok(false);
    }
    Ok(sent.status().is_success())
}

async fn in_condition(client: &Client) -> Result<bool, reqwest::Error> {
    if client
        .get("https://api.example.com/orders/3")
        .header("x-api-key", "EXAMPLE_MARKER_IN_CONDITION")
        .bearer_auth("EXAMPLE_MARKER_AUTH_IN_CONDITION")
        .send()
        .await?
        .status()
        .is_success()
    {
        return Ok(true);
    }
    Ok(false)
}

async fn from_constant(client: &Client) -> Result<bool, reqwest::Error> {
    let sent = client
        .get(format!("https://api.example.com/orders/4?api_key={API_TOKEN}"))
        .bearer_auth(API_TOKEN)
        .header("x-api-key", format!("v1:{API_TOKEN}"))
        .send()
        .await;
    match sent {
        Ok(response) if response.status() == StatusCode::OK => Ok(true),
        Ok(_) => Ok(false),
        Err(error) => Err(error),
    }
}

#[tokio::main]
async fn main() {
    let client = Client::new();
    let _ = by_header(&client).await;
    let _ = by_url(&client).await;
    let _ = by_method(&client).await;
    let _ = in_condition(&client).await;
    let _ = from_constant(&client).await;
}
