use std::env;

fn setting(name: &str) -> Option<String> {
    let name = format!("APP_{name}");
    env::var(name).ok()
}

pub fn region() -> Option<String> {
    setting("REGION")
}

pub fn bucket() -> Option<String> {
    setting("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
