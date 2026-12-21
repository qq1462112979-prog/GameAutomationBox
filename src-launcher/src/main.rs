#![cfg_attr(not(test), windows_subsystem = "windows")]

use std::cmp::Ordering;
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::ExitCode;

const SERVER_EXE_NAME: &str = "GameAutomationBox_Server.exe";
const CURRENT_FILE_NAME: &str = "current.txt";
const VERSIONS_DIR_NAME: &str = "versions";
const SOURCE_ENTRY_SCRIPT: &str = "run_gab.py";

#[cfg(windows)]
mod win32 {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn AllowSetForegroundWindow(dwProcessId: u32) -> i32;
        fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, utype: u32) -> i32;
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    fn to_wide_null(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn allow_foreground_any() {
        unsafe {
            let _ = AllowSetForegroundWindow(0xFFFF_FFFF);
        }
    }

    pub fn show_error_box(title: &str, message: &str) {
        let t = to_wide_null(OsStr::new(title));
        let m = to_wide_null(OsStr::new(message));
        unsafe {
            let _ = MessageBoxW(0, m.as_ptr(), t.as_ptr(), 0x10);
        }
    }

    pub fn shell_execute_open(exe: &std::path::Path, params: &str, cwd: &std::path::Path) -> isize {
        let op = to_wide_null(OsStr::new("open"));
        let file = to_wide_null(exe.as_os_str());
        let dir = to_wide_null(cwd.as_os_str());
        let param_buf = if params.is_empty() {
            None
        } else {
            Some(to_wide_null(OsStr::new(params)))
        };
        let param_ptr = param_buf.as_ref().map_or(ptr::null(), |v| v.as_ptr());
        unsafe { ShellExecuteW(0, op.as_ptr(), file.as_ptr(), param_ptr, dir.as_ptr(), 1) }
    }
}

fn sanitize_version_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('\u{feff}');
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('\0')
    {
        return None;
    }
    let mut components = Path::new(trimmed).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Some(trimmed.to_string()),
        _ => None,
    }
}

fn parse_semver_key(name: &str) -> (Vec<u64>, bool, String) {
    let stripped = name.trim().trim_start_matches(['v', 'V']);
    let mut nums = Vec::new();
    let mut num_end = 0;
    for (idx, ch) in stripped.char_indices() {
        if ch.is_ascii_digit() || ch == '.' {
            num_end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    let num_part = &stripped[..num_end];
    for seg in num_part.split('.') {
        if !seg.is_empty() {
            if let Ok(v) = seg.parse::<u64>() {
                nums.push(v);
            }
        }
    }
    let suffix = stripped[num_end..].trim().to_string();
    let is_stable = suffix.is_empty();
    (nums, is_stable, name.to_string())
}

fn compare_versions_desc(a: &str, b: &str) -> Ordering {
    let (na, sa, raw_a) = parse_semver_key(a);
    let (nb, sb, raw_b) = parse_semver_key(b);
    let max_len = na.len().max(nb.len());
    for i in 0..max_len {
        let va = *na.get(i).unwrap_or(&0);
        let vb = *nb.get(i).unwrap_or(&0);
        match vb.cmp(&va) {
            Ordering::Equal => continue,
            other => return other,
        }
    }
    match sb.cmp(&sa) {
        Ordering::Equal => raw_b.cmp(&raw_a),
        other => other,
    }
}

fn resolve_server_exe(root_dir: &Path) -> Option<(PathBuf, Option<String>)> {
    let versions_dir = root_dir.join(VERSIONS_DIR_NAME);
    if versions_dir.is_dir() {
        if let Ok(raw) = fs::read_to_string(root_dir.join(CURRENT_FILE_NAME)) {
            if let Some(ver) = sanitize_version_name(&raw) {
                let candidate = versions_dir.join(&ver).join(SERVER_EXE_NAME);
                if candidate.is_file() {
                    return Some((candidate, None));
                }
            }
        }

        let mut candidates: Vec<String> = Vec::new();
        if let Ok(entries) = fs::read_dir(&versions_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let Some(name_os) = path.file_name() else {
                    continue;
                };
                let name = name_os.to_string_lossy();
                if name.starts_with('.') || name.ends_with(".tmp") {
                    continue;
                }
                if path.join(SERVER_EXE_NAME).is_file() {
                    candidates.push(name.to_string());
                }
            }
        }
        candidates.sort_by(|a, b| compare_versions_desc(a, b));
        if let Some(best) = candidates.into_iter().next() {
            let candidate = versions_dir.join(&best).join(SERVER_EXE_NAME);
            return Some((candidate, Some(best)));
        }
    }

    let flat_candidate = root_dir.join(SERVER_EXE_NAME);
    if flat_candidate.is_file() {
        return Some((flat_candidate, None));
    }
    None
}

fn resolve_source_root(exe_dir: &Path) -> Option<PathBuf> {
    if exe_dir.join(SOURCE_ENTRY_SCRIPT).is_file() {
        return Some(exe_dir.to_path_buf());
    }
    let is_bin_dir = exe_dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.eq_ignore_ascii_case("bin"))
        .unwrap_or(false);
    if is_bin_dir {
        if let Some(parent) = exe_dir.parent() {
            if parent.join(SOURCE_ENTRY_SCRIPT).is_file() {
                return Some(parent.to_path_buf());
            }
        }
    }
    None
}

fn is_windowsapps_stub(path: &Path) -> bool {
    path.to_string_lossy()
        .to_ascii_lowercase()
        .contains("\\microsoft\\windowsapps\\")
}

fn find_exe_in_path_env(names: &[&str], path_env: Option<&OsStr>) -> Option<PathBuf> {
    let raw_path = path_env?;
    for name in names {
        for dir in env::split_paths(raw_path) {
            let cand = dir.join(name);
            if cand.is_file() && !is_windowsapps_stub(&cand) {
                return Some(cand);
            }
        }
    }
    None
}

fn resolve_source_python_with_path(
    source_root: &Path,
    use_console: bool,
    path_env: Option<&OsStr>,
) -> Option<PathBuf> {
    let py_names: &[&str] = if use_console {
        &["python.exe", "py.exe", "pythonw.exe", "pyw.exe"]
    } else {
        &["pythonw.exe", "pyw.exe", "python.exe", "py.exe"]
    };

    let venv_names: &[&str] = if use_console {
        &["python.exe", "pythonw.exe"]
    } else {
        &["pythonw.exe", "python.exe"]
    };

    for env_dir in [".venv", "venv", "env"] {
        let scripts_dir = source_root.join(env_dir).join("Scripts");
        for py_name in venv_names {
            let cand = scripts_dir.join(py_name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }

    find_exe_in_path_env(py_names, path_env)
}

fn build_source_args(run_script: &Path, raw_args: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(raw_args.len() + 2);
    out.push(run_script.to_string_lossy().into_owned());
    let has_mode_flag = raw_args
        .iter()
        .any(|a| a == "--console" || a == "--silent");
    if !has_mode_flag {
        out.push("--silent".to_string());
    }
    out.extend(raw_args.iter().cloned());
    out
}

fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| matches!(c, ' ' | '\t' | '\n' | '\x0b' | '"')) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            out.push_str(&"\\".repeat(backslashes * 2 + 1));
            out.push('"');
            backslashes = 0;
        } else {
            out.push_str(&"\\".repeat(backslashes));
            backslashes = 0;
            out.push(ch);
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

fn build_joined_args<I, S>(args: I) -> String
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .map(|s| quote_windows_arg(s.as_ref()))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(windows)]
fn run_launcher() -> ExitCode {
    let Ok(exe_path) = env::current_exe() else {
        win32::show_error_box("GameAutomationBox 启动失败", "无法定位当前启动器路径。");
        return ExitCode::from(1);
    };
    let Some(root_dir) = exe_path.parent() else {
        win32::show_error_box("GameAutomationBox 启动失败", "无法定位应用根目录。");
        return ExitCode::from(1);
    };

    let raw_args: Vec<String> = env::args_os()
        .skip(1)
        .map(|s| s.to_string_lossy().into_owned())
        .collect();

    if let Some((server_exe, repaired_ver)) = resolve_server_exe(root_dir) {
        if let Some(ver) = repaired_ver {
            let _ = fs::write(root_dir.join(CURRENT_FILE_NAME), format!("{ver}\n"));
        }

        let params = build_joined_args(raw_args);
        let work_dir = server_exe.parent().unwrap_or(root_dir);

        win32::allow_foreground_any();
        let rc = win32::shell_execute_open(&server_exe, &params, work_dir);
        if rc <= 32 {
            if rc != 5 {
                win32::show_error_box(
                    "GameAutomationBox 启动失败",
                    &format!("无法启动后台引擎 ({})，系统返回错误码: {}", server_exe.display(), rc),
                );
            }
            return ExitCode::from(1);
        }
        return ExitCode::SUCCESS;
    }

    if let Some(source_root) = resolve_source_root(root_dir) {
        let use_console = raw_args.iter().any(|a| a == "--console");
        let path_env = env::var_os("PATH");
        let Some(python_exe) = resolve_source_python_with_path(&source_root, use_console, path_env.as_deref()) else {
            win32::show_error_box(
                "GameAutomationBox 启动失败",
                "未找到可用的 Python 运行环境（已检查 .venv、venv 与系统 PATH）。\n\n请先运行根目录下的 setup_env.bat 初始化 .venv 虚拟环境，或安装 Python 3.10+ 后重试。",
            );
            return ExitCode::from(1);
        };

        let run_script = source_root.join(SOURCE_ENTRY_SCRIPT);
        let source_args = build_source_args(&run_script, &raw_args);
        let params = build_joined_args(source_args);

        win32::allow_foreground_any();
        let rc = win32::shell_execute_open(&python_exe, &params, &source_root);
        if rc <= 32 {
            if rc != 5 {
                win32::show_error_box(
                    "GameAutomationBox 启动失败",
                    &format!("无法通过 Python 启动源码入口 ({})，系统返回错误码: {}", python_exe.display(), rc),
                );
            }
            return ExitCode::from(1);
        }
        return ExitCode::SUCCESS;
    }

    win32::show_error_box(
        "GameAutomationBox 启动失败",
        "未找到可用的 GameAutomationBox_Server.exe 或 run_gab.py。\n\n请检查 versions/ 目录、源码根目录，或重新解压安装包。",
    );
    ExitCode::from(1)
}

#[cfg(not(windows))]
fn run_launcher() -> ExitCode {
    ExitCode::from(1)
}

fn main() -> ExitCode {
    run_launcher()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = env::temp_dir().join(format!("gab_launcher_test_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_sanitize_version_name_rejects_drive_prefix_and_ads() {
        assert_eq!(sanitize_version_name("C:evil"), None);
        assert_eq!(sanitize_version_name("foo:bar"), None);
        assert_eq!(sanitize_version_name("../x"), None);
        assert_eq!(sanitize_version_name("v0.7.2"), Some("v0.7.2".to_string()));
    }

    #[test]
    fn test_resolve_prefers_current_txt_and_falls_back_to_highest_semver() {
        let root = make_temp_dir("resolve");
        let v1 = root.join("versions").join("v0.6.2");
        let v2 = root.join("versions").join("v0.6.10");
        let staging = root.join("versions").join(".staging_v0.7.0");
        fs::create_dir_all(&v1).unwrap();
        fs::create_dir_all(&v2).unwrap();
        fs::create_dir_all(&staging).unwrap();
        fs::write(v1.join(SERVER_EXE_NAME), b"MZ").unwrap();
        fs::write(v2.join(SERVER_EXE_NAME), b"MZ").unwrap();
        fs::write(staging.join(SERVER_EXE_NAME), b"MZ").unwrap();

        fs::write(root.join(CURRENT_FILE_NAME), "\u{feff}v0.6.2\r\n").unwrap();
        let (exe, repaired) = resolve_server_exe(&root).unwrap();
        assert_eq!(exe, v1.join(SERVER_EXE_NAME));
        assert_eq!(repaired, None);

        fs::write(root.join(CURRENT_FILE_NAME), "v9.9.9").unwrap();
        let (exe2, repaired2) = resolve_server_exe(&root).unwrap();
        assert_eq!(exe2, v2.join(SERVER_EXE_NAME));
        assert_eq!(repaired2.as_deref(), Some("v0.6.10"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_sanitize_blocks_traversal_and_quotes_args() {
        assert_eq!(sanitize_version_name("../evil"), None);
        assert_eq!(sanitize_version_name("v0.6.2\\sub"), None);
        assert_eq!(sanitize_version_name("  v0.6.2 \n"), Some("v0.6.2".to_string()));
        assert_eq!(
            build_joined_args(["--trigger-schedule", "sched 1", "--flag=\"a\""]),
            "--trigger-schedule \"sched 1\" \"--flag=\\\"a\\\"\""
        );
    }

    #[test]
    fn test_resolve_source_root_and_python_prefers_venv_and_respects_console_flag() {
        let root = make_temp_dir("source_mode");
        let bin_dir = root.join("bin");
        let venv_scripts = root.join(".venv").join("Scripts");
        let sys_py_dir = root.join("sys_py");
        fs::create_dir_all(&bin_dir).unwrap();
        fs::create_dir_all(&venv_scripts).unwrap();
        fs::create_dir_all(&sys_py_dir).unwrap();
        fs::write(root.join(SOURCE_ENTRY_SCRIPT), b"print('ok')").unwrap();
        fs::write(venv_scripts.join("pythonw.exe"), b"MZ").unwrap();
        fs::write(venv_scripts.join("python.exe"), b"MZ").unwrap();
        fs::write(sys_py_dir.join("pythonw.exe"), b"MZ").unwrap();

        assert_eq!(resolve_source_root(&root), Some(root.clone()));
        assert_eq!(resolve_source_root(&bin_dir), Some(root.clone()));

        let path_os = sys_py_dir.as_os_str();
        assert_eq!(
            resolve_source_python_with_path(&root, false, Some(path_os)),
            Some(venv_scripts.join("pythonw.exe"))
        );
        assert_eq!(
            resolve_source_python_with_path(&root, true, Some(path_os)),
            Some(venv_scripts.join("python.exe"))
        );

        let args_silent = build_source_args(&root.join(SOURCE_ENTRY_SCRIPT), &["--tray".to_string()]);
        assert_eq!(args_silent[1], "--silent");
        assert_eq!(args_silent[2], "--tray");

        let args_console = build_source_args(&root.join(SOURCE_ENTRY_SCRIPT), &["--console".to_string()]);
        assert_eq!(args_console.len(), 2);
        assert_eq!(args_console[1], "--console");

        let _ = fs::remove_dir_all(&root);
    }
}
