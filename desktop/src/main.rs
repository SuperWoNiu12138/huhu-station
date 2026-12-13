#![windows_subsystem = "windows"]

use std::{
    io::{BufRead, BufReader},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Arc, OnceLock, Once},
};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const NO_WINDOW: u32 = 0x08000000;

fn root() -> PathBuf {
    let exe = std::env::current_exe().expect("无法确定驿站位置");
    let folder = exe.parent().unwrap();
    if folder.join("desktop.mjs").is_file() {
        return folder.to_owned();
    }
    // 直接运行本机 cargo 产物时也能找到驿站。
    if folder.parent().and_then(|p| p.file_name()).is_some_and(|n| n == "target") {
        if let Some(base) = folder.ancestors().nth(3) {
            if base.join("desktop.mjs").is_file() {
                return base.to_owned();
            }
        }
    }
    folder.to_owned()
}

fn endpoint(s: &str) -> Option<Url> {
    let url = Url::parse(s.trim()).ok()?;
    let token = url.path().strip_prefix('/')?.strip_suffix('/')?;
    (url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some_and(|p| p > 0)
        && url.username().is_empty() && url.password().is_none()
        && url.query().is_none() && url.fragment().is_none()
        && token.len() == 24
        && token.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
        .then_some(url)
}

fn startup_error(view: &WebviewWindow, message: &'static str) {
    // 界面只显示固定的可操作提示，不把错误输出或本机路径插进脚本。
    let _ = view.eval(format!("document.querySelector('.track')?.remove();const statusBox=document.getElementById('status');if(statusBox)statusBox.textContent='{message}'"));
    let _ = view.set_title("狐狐驿站 · 启动失败");
}

fn run_service(view: WebviewWindow, destination: Arc<OnceLock<Url>>) {
    let dir = root();
    if !dir.join("desktop.mjs").is_file() {
        startup_error(&view, "找不到桌面服务。请把程序放回狐狐驿站目录后重新打开。");
        return;
    }
    let node = std::env::var_os("ProgramFiles")
        .map(|p| PathBuf::from(p).join("nodejs").join("node.exe"))
        .filter(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from("node.exe"));
    // 子进程从标准输出报告本次专用地址。保留输入管道，桌面进程退出时由系统关闭。
    let Ok(mut child) = Command::new(node)
        .args(["--no-warnings","desktop.mjs"])
        .current_dir(dir)
        .creation_flags(NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn() else {
            startup_error(&view,"无法启动本机服务，请检查是否已安装 Node.js 24。");
            return;
        };
    // Child.wait 会关闭 child.stdin，需要让管道单独活到窗口结束。
    let _input = child.stdin.take();
    let mut line=String::new();
    let mut out=BufReader::new(child.stdout.take().unwrap());
    if let Some(url)=out.read_line(&mut line).ok().and_then(|_|endpoint(&line)) {
        let _=destination.set(url.clone());
        if view.navigate(url).is_ok(){
            let _=child.wait();
            let _=view.set_title("狐狐驿站 · 本机服务已退出，请重新打开");
            return;
        }
    }
    drop(_input);
    startup_error(&view, "本机服务未能启动。请检查 Node.js 24 和驿站目录中的文件，关闭窗口后重试。");
    let _=child.wait();
}

fn main(){
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app,_,_|{
            if let Some(w)=app.get_webview_window("main") {
                let _=w.unminimize();
                let _=w.show();
                let _=w.set_focus();
            }
        }))
        .setup(|app|{
            let destination=Arc::new(OnceLock::<Url>::new());
            let allow=destination.clone();
            let service=Once::new();
            WebviewWindowBuilder::new(app,"main",WebviewUrl::App("index.html".into()))
                .title("狐狐驿站")
                .inner_size(1210.,820.)
                .min_inner_size(680.,480.)
                .prevent_overflow()
                .center()
                .focused(true)
                .zoom_hotkeys_enabled(true)
                .data_directory(root().join(".webview"))
                .on_new_window(|_,_|NewWindowResponse::Deny)
                .on_navigation(move |url| {
                    if let Some(target)=allow.get(){return url==target}
                    matches!(url.host_str(),Some("tauri.localhost"|"localhost")) || url.as_str()=="about:blank"
                })
                .on_page_load(move |view,payload|{
                    if matches!(payload.event(),PageLoadEvent::Finished) && matches!(payload.url().host_str(),Some("tauri.localhost"|"localhost")){
                        service.call_once(|| {
                            let target=destination.clone();
                            std::thread::spawn(move ||run_service(view,target));
                        });
                    }
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("桌面窗口初始化失败");
}

#[cfg(test)]
mod tests {
    use super::endpoint;
    #[test]
    fn only_the_session_address_is_accepted(){
        let valid="http://127.0.0.1:54321/a1w2_4-AA123456789012345/";
        assert!(endpoint(valid).is_some());
        for other in [valid.replace("127.0.0.1","localhost"),valid.replace("127.0.0.1","example.org"),
            valid.replace("127.0.0.1","a@127.0.0.1"),format!("{valid}state"),format!("{valid}?foo=1"),
            "http://127.0.0.1:54321/".to_string()] {
            assert!(endpoint(&other).is_none());
        }
    }
}
