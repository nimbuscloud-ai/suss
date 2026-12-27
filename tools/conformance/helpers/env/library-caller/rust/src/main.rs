use std::env;

fn setting(name: &str) -> Option<String> {
    env::var(name).ok()
}

pub fn region() -> Option<String> {
    setting("REGION")
}

pub fn bucket() -> Option<String> {
    Some("BUCKET").and_then(setting)
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
