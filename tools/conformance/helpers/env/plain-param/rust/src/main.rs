use std::env;

fn setting(name: &str) -> String {
    env::var(name).unwrap_or_else(|_| panic!("{name} is missing"))
}

pub fn region() -> String {
    setting("REGION")
}

pub fn bucket() -> String {
    setting("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
