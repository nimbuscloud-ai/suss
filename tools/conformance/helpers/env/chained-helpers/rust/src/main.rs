use std::env;

fn raw_setting(name: &str) -> Result<String, String> {
    env::var(name).map_err(|_| format!("{name} is missing"))
}

fn app_setting(key: &str) -> Result<String, String> {
    raw_setting(&format!("APP_{key}"))
}

pub fn region() -> Result<String, String> {
    app_setting("REGION")
}

pub fn bucket() -> Result<String, String> {
    app_setting("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
