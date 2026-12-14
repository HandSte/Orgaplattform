#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    net::TcpStream,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};

use tauri::Manager;

struct LocalServer(Mutex<Child>);

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let resource_dir = app.path().resource_dir()?;
            let desktop_dir = resource_dir.join("resources").join("desktop");
            let node_exe = desktop_dir.join("node.exe");
            let server_js = desktop_dir.join("server.js");

            if !node_exe.exists() || !server_js.exists() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "Die lokale Essentia-Laufzeit fehlt im Installationspaket.",
                )
                .into());
            }

            let mut child = Command::new(&node_exe)
                .arg(&server_js)
                .current_dir(&desktop_dir)
                .env("HOSTNAME", "127.0.0.1")
                .env("PORT", "3210")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;

            let mut ready = false;
            for _ in 0..100 {
                if TcpStream::connect(("127.0.0.1", 3210)).is_ok() {
                    ready = true;
                    break;
                }
                if let Some(status) = child.try_wait()? {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::Other,
                        format!("Der lokale Essentia-Server wurde vorzeitig beendet: {status}"),
                    )
                    .into());
                }
                thread::sleep(Duration::from_millis(200));
            }

            if !ready {
                let _ = child.kill();
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "Der lokale Essentia-Server konnte nicht rechtzeitig gestartet werden.",
                )
                .into());
            }

            app.manage(LocalServer(Mutex::new(child)));

            let window = app.get_webview_window("main").ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "Das Essentia-Hauptfenster wurde nicht gefunden.",
                )
            })?;
            window.eval("window.location.replace('http://127.0.0.1:3210/boards')")?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Essentia Desktop konnte nicht initialisiert werden")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(server) = app_handle.try_state::<LocalServer>() {
                    if let Ok(mut child) = server.0.lock() {
                        let _ = child.kill();
                    }
                }
            }
        });
}
