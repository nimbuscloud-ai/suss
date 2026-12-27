use std::env;
use std::sync::LazyLock;

struct EnvConfig {
    prefix: String,
}

impl EnvConfig {
    fn new(prefix: &str) -> Self {
        Self {
            prefix: prefix.to_string(),
        }
    }

    fn setting(&self, key: &str) -> String {
        env::var(format!("{}{}", self.prefix, key)).unwrap()
    }
}

static CONFIG: LazyLock<EnvConfig> = LazyLock::new(|| EnvConfig::new("APP_"));

pub fn region() -> String {
    CONFIG.setting("REGION")
}

pub fn bucket() -> String {
    CONFIG.setting("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
