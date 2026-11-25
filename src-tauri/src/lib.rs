use tauri::webview::{Color, WebviewBuilder};
use tauri::{LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

const CHILD_WEBVIEW_LABEL: &str = "webui_child";

fn ensure_main_caller<R: tauri::Runtime>(webview: &tauri::Webview<R>) -> Result<(), String> {
  if webview.label() != "main" {
    return Err("仅允许主窗口控制内嵌子视图".to_string());
  }
  Ok(())
}

fn parse_http_url(raw: &str) -> Result<Url, String> {
  let parsed = Url::parse(raw.trim()).map_err(|e| format!("无效的目标 URL: {e}"))?;
  match parsed.scheme() {
    "http" | "https" => Ok(parsed),
    other => Err(format!("不支持的协议: {other}，仅允许 http/https")),
  }
}

#[tauri::command]
fn is_native_child_webview_supported(webview: tauri::Webview) -> bool {
  webview.label() == "main"
}

#[tauri::command]
async fn mount_child_webview(
  app: tauri::AppHandle,
  webview: tauri::Webview,
  url: String,
  x: f64,
  y: f64,
  width: f64,
  height: f64,
  force_reload: Option<bool>,
) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  let parsed_url = parse_http_url(&url)?;
  let pos = LogicalPosition::new(x.max(0.0), y.max(0.0));
  let size = LogicalSize::new(width.max(1.0), height.max(1.0));

  if let Some(child) = app.get_webview(CHILD_WEBVIEW_LABEL) {
    let needs_nav = child
      .url()
      .map(|cur| cur.as_str() != parsed_url.as_str())
      .unwrap_or(true);
    child.set_position(pos).map_err(|e| e.to_string())?;
    child.set_size(size).map_err(|e| e.to_string())?;
    if needs_nav {
      child.navigate(parsed_url).map_err(|e| e.to_string())?;
    } else if force_reload.unwrap_or(false) {
      child.reload().map_err(|e| e.to_string())?;
    }
    child.show().map_err(|e| e.to_string())?;
    return Ok(());
  }

  let main_window = app
    .get_window("main")
    .ok_or_else(|| "未找到主窗口 main".to_string())?;
  let builder = WebviewBuilder::new(CHILD_WEBVIEW_LABEL, WebviewUrl::External(parsed_url))
    .focused(false)
    .background_color(Color(11, 15, 25, 255));
  main_window
    .add_child(builder, pos, size)
    .map_err(|e| format!("挂载原生子 WebView 失败: {e}"))?;
  Ok(())
}

#[tauri::command]
fn resize_child_webview(
  app: tauri::AppHandle,
  webview: tauri::Webview,
  x: f64,
  y: f64,
  width: f64,
  height: f64,
) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  if let Some(child) = app.get_webview(CHILD_WEBVIEW_LABEL) {
    child
      .set_position(LogicalPosition::new(x.max(0.0), y.max(0.0)))
      .map_err(|e| e.to_string())?;
    child
      .set_size(LogicalSize::new(width.max(1.0), height.max(1.0)))
      .map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[tauri::command]
fn set_child_webview_visible(
  app: tauri::AppHandle,
  webview: tauri::Webview,
  visible: bool,
) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  if let Some(child) = app.get_webview(CHILD_WEBVIEW_LABEL) {
    if visible {
      child.show().map_err(|e| e.to_string())?;
    } else {
      child.hide().map_err(|e| e.to_string())?;
    }
  }
  Ok(())
}

#[tauri::command]
fn reload_child_webview(app: tauri::AppHandle, webview: tauri::Webview) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  if let Some(child) = app.get_webview(CHILD_WEBVIEW_LABEL) {
    child.reload().map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[cfg(target_os = "windows")]
fn allow_foreground_any() {
  unsafe extern "system" {
    fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
  }
  // ASFW_ANY (0xFFFFFFFF)：由当前前景桌面窗口显式放行前台焦点锁定，避免后台拉起的子窗口激活受阻
  unsafe {
    let _ = AllowSetForegroundWindow(0xFFFF_FFFF);
  }
}

#[cfg(not(target_os = "windows"))]
fn allow_foreground_any() {}

#[tauri::command]
fn prepare_background_launch(
  app: tauri::AppHandle,
  webview: tauri::Webview,
  minimize: bool,
) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  allow_foreground_any();
  if minimize {
    if let Some(main_window) = app.get_window("main") {
      main_window
        .minimize()
        .map_err(|e| format!("最小化主窗口失败: {e}"))?;
      allow_foreground_any();
    }
  }
  Ok(())
}

#[tauri::command]
fn close_child_webview(app: tauri::AppHandle, webview: tauri::Webview) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  if let Some(child) = app.get_webview(CHILD_WEBVIEW_LABEL) {
    child.close().map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![
      is_native_child_webview_supported,
      mount_child_webview,
      resize_child_webview,
      set_child_webview_visible,
      reload_child_webview,
      close_child_webview,
      prepare_background_launch,
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
