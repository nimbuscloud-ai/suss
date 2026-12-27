use std::env;

const PRIMARY: &str = "PRIMARY_URL";
const REPLICA: &str = "REPLICA_URL";

fn setting(name: &str) -> Option<String> {
    env::var(name).ok()
}

pub fn load_setting(is_primary: bool) -> Option<String> {
    let name = if is_primary { PRIMARY } else { REPLICA };
    setting(name)
}

fn main() {
    println!("{:?}", load_setting(env::args().len() > 1));
}
