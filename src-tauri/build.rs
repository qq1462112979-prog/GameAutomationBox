use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use tauri_build::{try_build, Attributes, WindowsAttributes};

fn resolve_window_icon() -> Option<PathBuf> {
    println!("cargo:rerun-if-env-changed=GAB_WINDOW_ICON_PATH");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    if let Some(raw) = env::var_os("GAB_WINDOW_ICON_PATH") {
        let p = PathBuf::from(raw);
        if p.exists() {
            println!("cargo:rerun-if-changed={}", p.display());
            return Some(p);
        }
    }
    let local = Path::new("icons/icon.ico");
    if !local.exists() {
        return None;
    }

    if let Ok(cwd) = env::current_dir() {
        if cwd.to_string_lossy().is_ascii() {
            return Some(local.to_path_buf());
        }
    }
    // GNU windres fails on non-ASCII workspace paths: stage icon into an ASCII dir
    let candidates = [
        env::var_os("OUT_DIR").map(PathBuf::from),
        Some(env::temp_dir()),
    ];
    for dir_opt in candidates.into_iter().flatten() {
        if dir_opt.to_string_lossy().is_ascii() {
            let staged = dir_opt.join("gab_window_icon.ico");
            if fs::copy(local, &staged).is_ok() {
                return Some(staged);
            }
        }
    }
    None
}

fn main() {
    let mut win_attribs = WindowsAttributes::new();
    if let Some(icon_path) = resolve_window_icon() {
        win_attribs = win_attribs.window_icon_path(icon_path);
    }

    let attributes = Attributes::new().windows_attributes(win_attribs);
    if let Err(error) = try_build(attributes) {
        panic!("Error executing tauri_build: {}", error);
    }
}
