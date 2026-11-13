use std::path::Path;
use tauri_build::{try_build, Attributes, WindowsAttributes};

fn main() {
    let ascii_icon = Path::new("C:/cargo_gab_target/icon.ico");
    let mut win_attribs = WindowsAttributes::new();
    if ascii_icon.exists() {
        win_attribs = win_attribs.window_icon_path("C:/cargo_gab_target/icon.ico");
    }

    let attributes = Attributes::new().windows_attributes(win_attribs);
    if let Err(error) = try_build(attributes) {
        panic!("Error executing tauri_build: {}", error);
    }
}
