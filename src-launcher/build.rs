use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn find_windres() -> Option<String> {
    for cand in ["x86_64-w64-mingw32-windres", "windres"] {
        if Command::new(cand).arg("--version").output().is_ok() {
            return Some(cand.to_string());
        }
    }
    None
}

fn resolve_icon_path() -> Option<PathBuf> {
    println!("cargo:rerun-if-env-changed=GAB_WINDOW_ICON_PATH");
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.ico");
    if let Some(raw) = env::var_os("GAB_WINDOW_ICON_PATH") {
        let p = PathBuf::from(raw);
        if p.exists() {
            println!("cargo:rerun-if-changed={}", p.display());
            return Some(p);
        }
    }
    let fallback = PathBuf::from("../src-tauri/icons/icon.ico");
    if !fallback.exists() {
        return None;
    }
    if let Some(out_dir) = env::var_os("OUT_DIR").map(PathBuf::from) {
        if out_dir.to_string_lossy().is_ascii() {
            let staged = out_dir.join("gab_launcher_icon.ico");
            if fs::copy(&fallback, &staged).is_ok() {
                return Some(staged);
            }
        }
    }
    None
}

fn main() {
    if env::var_os("CARGO_CFG_WINDOWS").is_none() {
        return;
    }
    let Some(icon_path) = resolve_icon_path() else {
        return;
    };
    let Some(windres) = find_windres() else {
        return;
    };
    let Some(out_dir) = env::var_os("OUT_DIR").map(PathBuf::from) else {
        return;
    };

    let icon_escaped = icon_path.to_string_lossy().replace('\\', "/");
    let rc_path = out_dir.join("launcher_res.rc");
    let obj_path = out_dir.join("launcher_res.o");
    let rc_body = format!("1 ICON \"{icon_escaped}\"\n");
    if fs::write(&rc_path, rc_body).is_err() {
        return;
    }

    let ok = Command::new(windres)
        .args([
            rc_path.to_string_lossy().as_ref(),
            "-O",
            "coff",
            "-o",
            obj_path.to_string_lossy().as_ref(),
        ])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if ok && obj_path.exists() {
        println!("cargo:rustc-link-arg={}", obj_path.display());
    }
}
