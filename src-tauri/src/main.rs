#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs::{self, OpenOptions},
    io::Write,
    net::TcpStream,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};

use tauri::Manager;

struct LocalServer(Mutex<Child>);

fn log_path() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("Essentia").join("logs").join("desktop.log")
}

fn log_message(path: &PathBuf, message: &str) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{message}");
    }
}

fn main() {
    let diagnostic_log = log_path();
    log_message(&diagnostic_log, "\n--- Essentia Desktop Start ---");
    let setup_log = diagnostic_log.clone();

    tauri::Builder::default()
        .setup(move |app| {
            log_message(&setup_log, "Tauri setup gestartet.");
            let resource_dir = app.path().resource_dir()?;
            log_message(&setup_log, &format!("Resource-Verzeichnis: {}", resource_dir.display()));

            // Tauri may return Windows verbatim paths (\\\\?\\C:\\...). Node.js
            // does not reliably resolve these as its entry-point argument.
            let normalize_windows_path = |path: PathBuf| -> PathBuf {
                let value = path.to_string_lossy();
                if let Some(stripped) = value.strip_prefix(r"\\?\\") {
                    PathBuf::from(stripped)
                } else {
                    path
                }
            };

            let desktop_dir = normalize_windows_path(
                resource_dir.join("resources").join("desktop")
            );
            let node_exe = normalize_windows_path(desktop_dir.join("node.exe"));
            let server_js = normalize_windows_path(desktop_dir.join("server.js"));
            log_message(&setup_log, &format!("Desktop-Runtime: {}", desktop_dir.display()));
            log_message(&setup_log, &format!("Node.js-Pfad: {}", node_exe.display()));
            log_message(&setup_log, &format!("Server-Pfad: {}", server_js.display()));

            if !node_exe.exists() || !server_js.exists() {
                let message = format!(
                    "Lokale Laufzeit fehlt. node.exe vorhanden: {}; server.js vorhanden: {}",
                    node_exe.exists(),
                    server_js.exists()
                );
                log_message(&setup_log, &message);
                return Err(std::io::Error::new(std::io::ErrorKind::NotFound, message).into());
            }

            let stdout_log = OpenOptions::new().create(true).append(true).open(&setup_log)?;
            let stderr_log = stdout_log.try_clone()?;
            log_message(&setup_log, "Starte lokalen Next.js-Server auf 127.0.0.1:3210.");

            let mut child = Command::new(&node_exe)
                .arg(&server_js)
                .current_dir(&desktop_dir)
                .env("HOSTNAME", "127.0.0.1")
                .env("PORT", "3210")
                .stdin(Stdio::null())
                .stdout(Stdio::from(stdout_log))
                .stderr(Stdio::from(stderr_log))
                .spawn()?;

            let mut ready = false;
            for _ in 0..100 {
                if TcpStream::connect(("127.0.0.1", 3210)).is_ok() {
                    ready = true;
                    break;
                }
                if let Some(status) = child.try_wait()? {
                    let message = format!("Lokaler Essentia-Server wurde vorzeitig beendet: {status}");
                    log_message(&setup_log, &message);
                    return Err(std::io::Error::new(std::io::ErrorKind::Other, message).into());
                }
                thread::sleep(Duration::from_millis(200));
            }

            if !ready {
                let _ = child.kill();
                let message = "Zeitüberschreitung: lokaler Essentia-Server antwortet nicht auf Port 3210.";
                log_message(&setup_log, message);
                return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, message).into());
            }

            log_message(&setup_log, "Lokaler Server ist erreichbar.");
            app.manage(LocalServer(Mutex::new(child)));

            let window = app.get_webview_window("main").ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::NotFound, "Essentia-Hauptfenster wurde nicht gefunden.")
            })?;
            window.eval("window.location.replace('http://127.0.0.1:3210/boards')")?;
            log_message(&setup_log, "Essentia-Fenster auf /boards umgeleitet.");

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Essentia Desktop konnte nicht initialisiert werden")
        .run(move |app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                log_message(&diagnostic_log, "Essentia Desktop wird beendet.");
                if let Some(server) = app_handle.try_state::<LocalServer>() {
                    if let Ok(mut child) = server.0.lock() {
                        let _ = child.kill();
                    }
                }
            }
        });
}
