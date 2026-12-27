use std::env;

pub fn setting(name: &str) -> Option<String> {
    env::var(name).ok()
}

pub fn region() -> Option<String> {
    setting("REGION")
}
