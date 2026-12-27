use std::env;

fn setting(service: &str, key: &str) -> String {
    match env::var(format!("{service}_{key}")) {
        Ok(value) => value,
        Err(_) => String::new(),
    }
}

pub fn orders_host() -> String {
    setting("ORDERS", "HOST")
}

pub fn users_port() -> String {
    setting("USERS", "PORT")
}

fn main() {
    println!("{:?}", orders_host());
    println!("{:?}", users_port());
}
