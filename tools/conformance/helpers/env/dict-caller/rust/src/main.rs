use std::collections::HashMap;
use std::env;

type Source = fn(&str) -> Option<String>;

fn setting(name: &str) -> Option<String> {
    env::var(name).ok()
}

fn nothing(_name: &str) -> Option<String> {
    None
}

pub fn region() -> Option<String> {
    setting("REGION")
}

pub fn bucket(source: &str) -> Option<String> {
    let sources: HashMap<&str, Source> = HashMap::from([
        ("setting", setting as Source),
        ("nothing", nothing as Source),
    ]);
    sources[source]("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket(&env::args().nth(1).unwrap_or_default()));
}
