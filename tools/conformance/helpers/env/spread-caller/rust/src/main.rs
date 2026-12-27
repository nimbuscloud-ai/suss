//! A macro passes its arguments on to the helper, since Rust can't spread a list into parameters.
use std::env;

macro_rules! setting_of {
    ($($argument:expr),*) => {
        setting($($argument),*)
    };
}

fn setting(name: &str) -> Option<String> {
    env::var(name).ok()
}

pub fn region() -> Option<String> {
    setting("REGION")
}

pub fn bucket() -> Option<String> {
    setting_of!("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
