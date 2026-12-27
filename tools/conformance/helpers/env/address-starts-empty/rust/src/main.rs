use std::env;

pub fn region(ready: bool) -> Option<String> {
    let mut name = None;
    if ready {
        name = Some("REGION");
    }
    if let Some(name) = name {
        return env::var(name).ok();
    }
    None
}

fn main() {
    println!("{:?}", region(env::args().len() > 1));
}
