//! API tests through the real router (no network).

use crate::app::{router, App};
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value as J};
use tower::ServiceExt;

struct Client {
    app: axum::Router,
    cookie: Option<String>,
}

impl Client {
    async fn send(&mut self, method: &str, path: &str, body: Option<J>, csrf: bool) -> (StatusCode, J, axum::http::HeaderMap, Vec<u8>) {
        let mut req = Request::builder().method(method).uri(path);
        if csrf {
            req = req.header("x-ft", "1");
        }
        if let Some(c) = &self.cookie {
            req = req.header("cookie", c);
        }
        let req = match body {
            Some(b) => req.header("content-type", "application/json").body(Body::from(b.to_string())).unwrap(),
            None => req.body(Body::empty()).unwrap(),
        };
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        if let Some(sc) = headers.get("set-cookie") {
            let v = sc.to_str().unwrap().split(';').next().unwrap().to_string();
            self.cookie = if v.ends_with('=') { None } else { Some(v) };
        }
        let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        let json = serde_json::from_slice(&bytes).unwrap_or(J::Null);
        (status, json, headers, bytes)
    }
    async fn post(&mut self, path: &str, body: J) -> (StatusCode, J) {
        let (s, j, _, _) = self.send("POST", path, Some(body), true).await;
        (s, j)
    }
    async fn get(&mut self, path: &str) -> (StatusCode, J) {
        let (s, j, _, _) = self.send("GET", path, None, false).await;
        (s, j)
    }
}

#[tokio::test]
async fn accounts_families_roles_and_exports() {
    let dir = tempfile::tempdir().unwrap();
    let app = App::new(dir.path().to_path_buf(), false).unwrap();
    let mut ann = Client { app: router(app.clone()), cookie: None };
    let mut bob = Client { app: router(app.clone()), cookie: None };

    // first run
    assert_eq!(ann.get("/api/session").await.1["setupNeeded"], true);
    let (s, _) = ann.post("/api/setup", json!({"username": "ann", "displayName": "Ann", "password": "correct horse"})).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ann.get("/api/session").await.1["user"]["isAdmin"], true);
    assert_eq!(bob.post("/api/setup", json!({"username": "x", "password": "correct horse"})).await.0, StatusCode::FORBIDDEN);

    // CSRF header required
    let (s, _, _, _) = ann.send("POST", "/api/trees", Some(json!({"name": "x"})), false).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // a family with the sample data
    let tree = ann.post("/api/trees/sample", json!({})).await.1["id"].as_i64().unwrap();
    let t = ann.post(&format!("/api/t/{tree}/call/tree_data"), json!({})).await.1;
    assert_eq!(t["people"].as_array().unwrap().len(), 38);

    // invite Bob as a viewer
    let tok = ann.post(&format!("/api/t/{tree}/invites"), json!({"role": "viewer"})).await.1["token"].as_str().unwrap().to_string();
    assert_eq!(bob.get(&format!("/api/invite/{tok}")).await.1["invite"]["treeName"], "Sample family");
    assert_eq!(bob.post("/api/register", json!({"token": tok, "username": "bob", "displayName": "Bob", "password": "bobs password"})).await.0, StatusCode::OK);
    assert_eq!(bob.get("/api/trees").await.1["trees"][0]["role"], "viewer");

    // viewers read but can't write
    assert_eq!(bob.post(&format!("/api/t/{tree}/call/tree_data"), json!({})).await.0, StatusCode::OK);
    let (s, j) = bob.post(&format!("/api/t/{tree}/call/add_person"), json!({"row": {"given": "Zed"}})).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{j}");

    // promote Bob; both edit; undo is per person
    let bob_id = bob.get("/api/session").await.1["user"]["id"].as_i64().unwrap();
    ann.post(&format!("/api/t/{tree}/members"), json!({"userId": bob_id, "role": "editor"})).await;
    let zed = bob.post(&format!("/api/t/{tree}/call/add_person"), json!({"row": {"given": "Zed"}})).await.1.as_i64().unwrap();
    ann.post(&format!("/api/t/{tree}/call/add_person"), json!({"row": {"given": "Yara"}})).await;
    assert_eq!(bob.post(&format!("/api/t/{tree}/call/history"), json!({})).await.1["undo"], "Add Zed");
    assert_eq!(ann.post(&format!("/api/t/{tree}/call/history"), json!({})).await.1["undo"], "Add Yara");
    ann.post(&format!("/api/t/{tree}/call/update_person"), json!({"id": zed, "row": {"given": "Zedd"}})).await;
    let (s, j) = bob.post(&format!("/api/t/{tree}/call/undo"), json!({})).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(j["error"].as_str().unwrap().contains("someone has changed"));

    // strangers see nothing
    let mut eve = Client { app: router(app.clone()), cookie: None };
    assert_eq!(eve.post(&format!("/api/t/{tree}/call/tree_data"), json!({})).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(eve.get(&format!("/api/t/{tree}/media/thumb/abc/256")).await.0, StatusCode::UNAUTHORIZED);

    // export the backup and restore it as a new family (desktop format)
    let (s, _, h, zip) = ann.send("GET", &format!("/api/t/{tree}/export/backup"), None, false).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h["content-disposition"].to_str().unwrap().contains(".zip"));
    assert!(zip.starts_with(b"PK"));
    let unpacked = dir.path().join("check");
    std::fs::write(dir.path().join("b.zip"), &zip).unwrap();
    ft_core::backup::restore(&dir.path().join("b.zip"), &unpacked).unwrap();
    let c = ft_core::db::open(&unpacked.join("tree.db")).unwrap();
    assert_eq!(ft_core::family::tree_data(&c).unwrap().people.len(), 40);

    // GEDCOM 7 download
    let (s, _, h, gdz) = ann.send("POST", &format!("/api/t/{tree}/export/gedcom"), Some(json!({"version": "7.0", "privacy": "details"})), true).await;
    assert_eq!(s, StatusCode::OK, "{}", String::from_utf8_lossy(&gdz));
    assert!(h["content-disposition"].to_str().unwrap().contains(".gdz"));

    // the last owner can't leave; Bob can leave
    let ann_id = ann.get("/api/session").await.1["user"]["id"].as_i64().unwrap();
    assert_eq!(ann.post(&format!("/api/t/{tree}/members"), json!({"userId": ann_id, "role": null})).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(bob.post(&format!("/api/t/{tree}/members"), json!({"userId": bob_id, "role": null})).await.0, StatusCode::OK);
    assert_eq!(bob.get("/api/trees").await.1["trees"].as_array().unwrap().len(), 0);

    // wrong passwords are throttled
    let mut x = Client { app: router(app.clone()), cookie: None };
    for _ in 0..5 {
        assert_eq!(x.post("/api/login", json!({"username": "bob", "password": "nope nope"})).await.0, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(x.post("/api/login", json!({"username": "bob", "password": "bobs password"})).await.0, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(ann.post("/api/logout", json!({})).await.0, StatusCode::OK);
    assert_eq!(ann.get("/api/trees").await.0, StatusCode::UNAUTHORIZED);
}
