#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{SocketAddr, TcpStream};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::webview::PageLoadEvent;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const ADDR: &str = "127.0.0.1:4777";

struct Server(Mutex<Option<Child>>);

fn server_up() -> bool {
    let addr: SocketAddr = ADDR.parse().expect("valid address");
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
}

// Reuses a server that is already running; otherwise starts one and waits for it.
fn start_server() -> Option<Child> {
    if server_up() {
        return None;
    }
    // shortcut: runs the server from this repo checkout; a packaged build would ship it beside the exe.
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/server.mjs");
    let mut cmd = Command::new("node");
    cmd.args(["--no-warnings", script]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            eprintln!("Docket: could not start node: {error}");
            return None;
        }
    };
    let started = Instant::now();
    while !server_up() && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(100));
    }
    Some(child)
}

// Dark caption and border in the page's own colours, so the frame doesn't flash white.
#[cfg(windows)]
fn dark_frame(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    let Ok(raw) = window.hwnd() else { return };
    let hwnd = raw.0 as HWND;
    let set = |attribute: u32, value: u32| unsafe {
        DwmSetWindowAttribute(hwnd, attribute, &value as *const u32 as *const c_void, 4);
    };
    set(DWMWA_USE_IMMERSIVE_DARK_MODE, 1);
    set(DWMWA_WINDOW_CORNER_PREFERENCE, 2);
    set(DWMWA_BORDER_COLOR, 0x0029_2929);
    set(DWMWA_CAPTION_COLOR, 0x0016_1616);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            app.manage(Server(Mutex::new(start_server())));
            let url = format!("http://{ADDR}").parse().expect("valid url");
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Docket")
                .inner_size(1280.0, 820.0)
                .min_inner_size(900.0, 600.0)
                .visible(false)
                .on_page_load(|window, payload| {
                    if payload.event() == PageLoadEvent::Finished {
                        let _ = window.show();
                    }
                })
                .build()?;
            #[cfg(windows)]
            dark_frame(&window);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Docket")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(mut child) = app.state::<Server>().0.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}
