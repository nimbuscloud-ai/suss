mod helper;

use helper::setting;

pub fn region() -> String {
    setting("REGION")
}

pub fn bucket() -> String {
    setting("BUCKET")
}

fn main() {
    println!("{:?}", region());
    println!("{:?}", bucket());
}
