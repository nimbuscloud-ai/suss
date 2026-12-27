use std::env;

struct EnvConfig;

impl EnvConfig {
    fn setting(&self, name: &str) -> Option<String> {
        env::var(name).ok()
    }
}

static CONFIG: EnvConfig = EnvConfig;

pub fn region() -> Option<String> {
    CONFIG.setting("REGION")
}

pub fn bucket() -> Option<String> {
    CONFIG.setting("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
