//! `clap` reads the variable and calls a function when it's missing. Rust has no default for a
//! parameter, and this is where a Rust program gives a setting a function as its default.
use clap::Parser;

fn local() -> String {
    "local".to_string()
}

#[derive(Parser)]
#[command(version = env!("CARGO_PKG_VERSION"))]
struct Settings {
    #[arg(long, env = "REGION")]
    region: String,
}

#[derive(Parser)]
struct AppSettings {
    #[arg(long, env = "APP_BUCKET", default_value_t = local())]
    bucket: String,
}

pub fn region() -> String {
    Settings::parse().region
}

pub fn bucket() -> String {
    AppSettings::parse().bucket
}

/// Fixed when the crate is compiled, so nothing is read when it runs.
pub fn commit() -> &'static str {
    option_env!("APP_COMMIT").unwrap_or("unknown")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
    println!("{:?}", commit());
}
