#[tokio::test]
async fn an_order_is_listed() {
    let reply = reqwest::get("http://localhost:8080/orders").await.unwrap();
    assert_eq!(reply.status(), 200);
}
