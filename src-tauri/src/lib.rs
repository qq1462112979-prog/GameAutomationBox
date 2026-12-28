use tauri::webview::{Color, WebviewBuilder};
use tauri::{LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindowBuilder};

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
fn close_child_webview(app: tauri::AppHandle, webview: tauri::Webview) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  if let Some(child) = app.get_webview(CHILD_WEBVIEW_LABEL) {
    child.close().map_err(|e| e.to_string())?;
  }
  Ok(())
}

fn parse_loopback_http_url(raw: &str) -> Result<Url, String> {
  let parsed = parse_http_url(raw)?;
  let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
  if host != "127.0.0.1" && host != "localhost" && host != "::1" && host != "[::1]" {
    return Err("仅允许导航至本机回环地址 (127.0.0.1 / localhost)".to_string());
  }
  Ok(parsed)
}

fn resolve_startup_target_url() -> Option<Url> {
  let mut args = std::env::args().skip(1);
  while let Some(arg) = args.next() {
    if arg == "--url" {
      if let Some(val) = args.next() {
        if let Ok(parsed) = parse_loopback_http_url(&val) {
          return Some(parsed);
        }
      }
    } else if let Some(val) = arg.strip_prefix("--url=") {
      if let Ok(parsed) = parse_loopback_http_url(val) {
        return Some(parsed);
      }
    }
  }
  if let Ok(env_val) = std::env::var("GAB_TARGET_URL") {
    if let Ok(parsed) = parse_loopback_http_url(&env_val) {
      return Some(parsed);
    }
  }
  None
}

#[tauri::command]
fn navigate_main_window(
  app: tauri::AppHandle,
  webview: tauri::Webview,
  url: String,
) -> Result<(), String> {
  ensure_main_caller(&webview)?;
  let parsed_url = parse_loopback_http_url(&url)?;
  if let Some(main_webview) = app.get_webview("main") {
    main_webview.navigate(parsed_url).map_err(|e| e.to_string())?;
    return Ok(());
  }
  Err("未找到主视图 main".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![
      mount_child_webview,
      resize_child_webview,
      set_child_webview_visible,
      close_child_webview,
      navigate_main_window,
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      let mut window_cfg = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or("tauri.conf.json 缺少主窗口配置")?;
      if let Some(target_url) = resolve_startup_target_url() {
        window_cfg.url = WebviewUrl::External(target_url);
      }
      WebviewWindowBuilder::from_config(app.handle(), &window_cfg)?
        .build()
        .map_err(|e| format!("创建主窗口失败: {e}"))?;
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
