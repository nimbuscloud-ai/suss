use std::env;

pub fn setting(name: &str) -> String {
    env::var(name).expect("every setting is given to the container")
}
