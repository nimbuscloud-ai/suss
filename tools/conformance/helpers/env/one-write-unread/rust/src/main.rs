use std::env;

pub fn region(given: &str) -> Option<String> {
    let mut name = "REGION";
    if !given.is_empty() {
        name = given;
    }
    env::var(name).ok()
}

fn main() {
    println!("{:?}", region(&env::args().nth(1).unwrap_or_default()));
}
