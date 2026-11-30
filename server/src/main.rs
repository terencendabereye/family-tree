//! Family Tree web server: one binary with the web app inside.
//!
//! FT_DATA   data folder (default ./data): server.db + trees/<id>/ (same format as the desktop app)
//! FT_ADDR   listen address (default 0.0.0.0:8080)
//! FT_INSECURE_COOKIES=1  allow sign-in over plain http (local testing only; behind HTTPS leave unset)

mod app;
mod store;
#[cfg(test)]
mod tests;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().with_target(false).init();
    let data = std::path::PathBuf::from(std::env::var("FT_DATA").unwrap_or_else(|_| "data".into()));
    let addr = std::env::var("FT_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let secure = std::env::var("FT_INSECURE_COOKIES").map(|v| v != "1").unwrap_or(true);
    let app = match app::App::new(data.clone(), secure) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("can't open the data folder {}: {}", data.display(), e.0);
            std::process::exit(1);
        }
    };
    let listener = tokio::net::TcpListener::bind(&addr).await.unwrap_or_else(|e| {
        eprintln!("can't listen on {addr}: {e}");
        std::process::exit(1);
    });
    tracing::info!("Family Tree on http://{addr}, data in {}", data.display());
    axum::serve(listener, app::router(app))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .unwrap();
}
