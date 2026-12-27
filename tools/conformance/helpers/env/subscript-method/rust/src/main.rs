//! `envy` fills a struct from the variables with its fields' names. A subscript in Rust returns
//! a reference, so it can't return a value that it has only now read from the environment.
use serde::Deserialize;

#[derive(Deserialize)]
struct Settings {
    region: String,
}

#[derive(Deserialize)]
struct AppSettings {
    #[serde(rename = "bucket", default)]
    bucket_name: Option<String>,
}

pub fn region() -> Result<String, envy::Error> {
    let settings: Settings = envy::from_env()?;
    Ok(settings.region)
}

pub fn bucket() -> Option<String> {
    let app_settings = envy::prefixed("APP_").from_env::<AppSettings>().ok()?;
    app_settings.bucket_name
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
