use std::env;
use std::env::VarError;

struct SettingOptions<'a> {
    name: &'a str,
}

fn setting(options: &SettingOptions) -> Result<String, VarError> {
    let value = env::var(options.name)?;
    Ok(value)
}

pub fn region() -> Result<String, VarError> {
    setting(&SettingOptions { name: "REGION" })
}

pub fn bucket() -> Result<String, VarError> {
    let bucket = setting(&SettingOptions { name: "BUCKET" })?;
    Ok(bucket)
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
