//! A caller passes `None` for the default, since Rust has no default for a parameter.
use std::env;

fn setting(name: Option<&str>) -> String {
    env::var(name.unwrap_or("REGION")).unwrap_or_default()
}

pub fn default_region() -> String {
    setting(None)
}

pub fn bucket() -> String {
    setting(Some("BUCKET"))
}

fn main() {
    println!("{:?}", default_region());
    println!("{:?}", bucket());
}
