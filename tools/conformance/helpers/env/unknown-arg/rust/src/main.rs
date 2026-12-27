use std::env;

fn setting(name: &str) -> Option<String> {
    env::var(name).ok()
}

pub fn region() -> Option<String> {
    setting("REGION")
}

pub fn dynamic_setting(name: &str) -> Option<String> {
    setting(name)
}

fn main() {
    println!("{:?}", region());
    println!(
        "{:?}",
        dynamic_setting(&env::args().nth(1).unwrap_or_default())
    );
}
