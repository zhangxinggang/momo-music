use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::PathBuf, time::Duration};
use uuid::Uuid;
use windows_sys::Win32::Security::Credentials::*;

pub type Result<T> = std::result::Result<T, String>;
#[derive(Clone)]
pub struct Database {
    pub path: PathBuf,
    pub identifier: String,
}
impl Database {
    pub fn open(&self) -> Result<Connection> {
        let db = Connection::open(&self.path).map_err(err)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(err)?;
        Ok(db)
    }
    pub fn init(&self) -> Result<()> {
        self.open()?.execute_batch("PRAGMA journal_mode=WAL;
          CREATE TABLE IF NOT EXISTS works(id TEXT PRIMARY KEY, title TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, data TEXT NOT NULL, credential TEXT NOT NULL, active INTEGER NOT NULL);").map_err(err)
    }

    fn delete_work(&self, id: &str) -> Result<()> {
        self.open()?
            .execute("DELETE FROM works WHERE id=?1", [id])
            .map_err(err)?;
        Ok(())
    }
}
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
pub fn save_work(db: tauri::State<Database>, work: Value) -> Result<()> {
    let id = work["id"].as_str().ok_or("作品缺少 ID")?;
    let title = work["title"]
        .as_str()
        .filter(|x| !x.trim().is_empty())
        .ok_or("请输入作品名称")?;
    db.open()?.execute("INSERT INTO works VALUES (?1,?2,?3,unixepoch()) ON CONFLICT(id) DO UPDATE SET title=excluded.title,data=excluded.data,updated=excluded.updated",params![id,title,work.to_string()]).map_err(err)?;
    Ok(())
}
#[tauri::command]
pub fn list_works(db: tauri::State<Database>) -> Result<Vec<Value>> {
    let db = db.open()?;
    let mut stmt = db
        .prepare("SELECT data,updated FROM works ORDER BY updated DESC,rowid DESC")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(err)?;
    let mut works = Vec::new();
    for row in rows {
        let (data, updated) = row.map_err(err)?;
        let mut work: Value = serde_json::from_str(&data).map_err(err)?;
        work["updated"] = updated.into();
        works.push(work);
    }
    Ok(works)
}

#[derive(Serialize)]
pub struct RecordPage {
    page: i64,
    total: i64,
    works: Vec<Value>,
}

fn read_record_page(db: &Database, page: i64, size: i64) -> Result<RecordPage> {
    let mut conn = db.open()?;
    // A deletion during navigation must not leave the count and rows out of sync.
    let tx = conn.transaction().map_err(err)?;
    let size = size.clamp(1, 50);
    let total: i64 = tx.query_row(
        "SELECT count(*) FROM works WHERE json_extract(data,'$.midi') IS NULL",
        [], |row| row.get(0)
    ).map_err(err)?;
    let page = page.clamp(1, ((total + size - 1) / size).max(1));
    let mut stmt = tx.prepare(
        "SELECT data,updated FROM works WHERE json_extract(data,'$.midi') IS NULL
         ORDER BY updated DESC,rowid DESC LIMIT ?1 OFFSET ?2"
    ).map_err(err)?;
    let rows = stmt.query_map(params![size, (page-1)*size], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    }).map_err(err)?;
    let mut works = Vec::new();
    for row in rows {
        let (data, updated) = row.map_err(err)?;
        let mut work: Value = serde_json::from_str(&data).map_err(err)?;
        work["updated"] = updated.into();
        works.push(work);
    }
    Ok(RecordPage { page, total, works })
}

#[tauri::command]
pub fn list_record_page(db: tauri::State<Database>, page: i64, size: i64) -> Result<RecordPage> {
    read_record_page(&db, page, size)
}

#[tauri::command]
pub fn delete_work(db: tauri::State<Database>, id: String) -> Result<()> {
    db.delete_work(&id)
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub api_protocol: String,
    pub api_url: String,
    pub model: String,
}
impl Profile {
    pub fn validate(&self) -> Result<()> {
        let url = tauri::Url::parse(&self.api_url).map_err(|_| "模型地址无效")?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.has_host()
            || !url.username().is_empty()
            || url.password().is_some()
            || self.id.trim().is_empty()
            || self.id.len() > 200
            || self.name.trim().is_empty()
            || self.model.trim().is_empty()
            || !["openai", "anthropic", "gemini"].contains(&self.api_protocol.as_str())
        {
            return Err("请检查名称、协议、模型和服务地址".into());
        }
        Ok(())
    }

    fn check_reuse(&self, old: &Self) -> Result<()> {
        if self.id != old.id || self.api_protocol != old.api_protocol || self.api_url != old.api_url {
            return Err("接口已变更，请重新填写 API Key".into());
        }
        Ok(())
    }
}
fn credential_name(db: &Database, id: &str) -> Vec<u16> {
    let namespace = match db.identifier.as_str() {
        "studio.momo.music" => "MomoMusic",
        other => other,
    };
    format!("{namespace}/{id}\0").encode_utf16().collect()
}
fn store_key(db: &Database, id: &str, key: &str) -> Result<()> {
    let mut name = credential_name(db, id);
    let bytes = key.as_bytes();
    if bytes.len() > 2560 {
        return Err("密钥过长".into());
    }
    unsafe {
        let mut c: CREDENTIALW = std::mem::zeroed();
        c.Type = CRED_TYPE_GENERIC;
        c.TargetName = name.as_mut_ptr();
        c.CredentialBlob = bytes.as_ptr() as _;
        c.CredentialBlobSize = bytes.len() as u32;
        c.Persist = CRED_PERSIST_LOCAL_MACHINE;
        if CredWriteW(&c, 0) == 0 {
            return Err(err(std::io::Error::last_os_error()));
        }
    }
    Ok(())
}
fn delete_key(db: &Database, id: &str) {
    if !id.is_empty() {
        unsafe {
            CredDeleteW(credential_name(db, id).as_ptr(), CRED_TYPE_GENERIC, 0);
        }
    }
}
fn read_key(db: &Database, id: &str) -> Result<String> {
    if id.is_empty() {
        return Err("请在模型设置中填写 API Key".into());
    }
    unsafe {
        let mut cred = std::ptr::null_mut();
        if CredReadW(
            credential_name(db, id).as_ptr(),
            CRED_TYPE_GENERIC,
            0,
            &mut cred,
        ) == 0
        {
            return Err("无法读取系统凭据，请重新填写密钥".into());
        }
        let data =
            std::slice::from_raw_parts((*cred).CredentialBlob, (*cred).CredentialBlobSize as usize);
        let value = String::from_utf8(data.to_vec()).map_err(err);
        CredFree(cred as _);
        value
    }
}

fn stored_profile(conn: &Connection, id: &str) -> Result<Option<(Profile, String)>> {
    let row = conn.query_row(
        "SELECT data, credential FROM profiles WHERE id=?1",
        [id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    ).optional().map_err(err)?;
    row.map(|(data, credential)| {
        let profile: Profile = serde_json::from_str(&data).map_err(err)?;
        if profile.id != id {
            return Err("模型配置 ID 不一致".into());
        }
        Ok((profile, credential))
    }).transpose()
}

#[derive(Deserialize)]
pub struct TestModel {
    profile: Profile,
    key: String,
}

// Generation accepts only an ID. Draft credentials are scoped to a connection test.
pub fn resolve_model(db: &Database, id: &str, test: Option<TestModel>) -> Result<(Profile, String)> {
    if let Some(draft) = &test {
        draft.profile.validate()?;
        if draft.profile.id != id {
            return Err("测试模型 ID 不一致".into());
        }
        if !draft.key.is_empty() {
            return Ok((draft.profile.clone(), draft.key.clone()));
        }
    }
    let (saved, credential) = stored_profile(&db.open()?, id)?.ok_or("请先保存模型和密钥")?;
    let profile = match test {
        Some(draft) => {
            draft.profile.check_reuse(&saved)?;
            draft.profile
        }
        None => saved,
    };
    profile.validate()?;
    Ok((profile, read_key(db, &credential)?))
}

#[tauri::command]
pub fn save_profile(db: tauri::State<Database>, profile: Profile, key: String) -> Result<()> {
    save_selection(&db, profile, key)
}
fn save_selection(db: &Database, profile: Profile, key: String) -> Result<()> {
    profile.validate()?;
    let mut connection = db.open()?;
    let tx = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let stored = stored_profile(&tx, &profile.id)?;
    let key = key.trim();
    let credential = if key.is_empty() {
        let (saved, old) = stored.as_ref().filter(|(_, cred)| !cred.is_empty())
            .ok_or("请填写 API Key")?;
        profile.check_reuse(saved)?;
        old.clone()
    } else {
        Uuid::new_v4().to_string()
    };
    tx.execute("UPDATE profiles SET active=0", [])
        .map_err(err)?;
    tx.execute(
        "INSERT OR REPLACE INTO profiles VALUES(?1,?2,?3,1)",
        params![
            profile.id,
            serde_json::to_string(&profile).map_err(err)?,
            credential
        ],
    )
    .map_err(err)?;
    if !key.is_empty() {
        store_key(db, &credential, key)?;
    }
    if let Err(e) = tx.commit() {
        if !key.is_empty() {
            delete_key(db, &credential);
        }
        return Err(err(e));
    }
    if let Some((_, old)) = stored {
        if old != credential {
            delete_key(db, &old);
        }
    }
    Ok(())
}
#[derive(Serialize)]
pub struct SavedProfile {
    #[serde(flatten)]
    pub profile: Profile,
    pub active: bool,
}

#[tauri::command]
pub fn list_profiles(db: tauri::State<Database>) -> Result<Vec<SavedProfile>> {
    saved_profiles(&db)
}
fn saved_profiles(db: &Database) -> Result<Vec<SavedProfile>> {
    let db = db.open()?;
    let mut stmt = db
        .prepare("SELECT data,active FROM profiles ORDER BY active DESC,rowid DESC")
        .map_err(err)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))).map_err(err)?;
    rows.map(|row| {
        let (data, active) = row.map_err(err)?;
        Ok(SavedProfile { profile: serde_json::from_str(&data).map_err(err)?, active })
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::Database;

    #[test]
    fn selecting_an_existing_model_keeps_keys_separate_and_checks_endpoints() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database {
            path: dir.path().join("models.sqlite3"),
            identifier: uuid::Uuid::new_v4().to_string(),
        };
        db.init().unwrap();
        for (id, active) in [("a", true), ("b", false)] {
            let data = serde_json::json!({
                "id": id, "name": "默认模型", "model": format!("model-{id}"),
                "apiProtocol": "openai", "apiUrl": format!("https://{id}.example/v1"),
            });
            db.open().unwrap().execute(
                "INSERT INTO profiles VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![id, data.to_string(), format!("vault-{id}"), active],
            ).unwrap();
        }
        let mut model_b = super::stored_profile(&db.open().unwrap(), "b").unwrap().unwrap().0;
        super::save_selection(&db, model_b.clone(), String::new()).unwrap();
        let list = super::saved_profiles(&db).unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0].active && !list[1].active);
        assert_eq!(list[0].profile.id, "b");
        assert!(!serde_json::to_string(&list).unwrap().contains("vault-"));
        for id in ["a", "b"] {
            let (_, key) = super::stored_profile(&db.open().unwrap(), id).unwrap().unwrap();
            assert_eq!(key, format!("vault-{id}"));
        }
        model_b.api_url = "https://elsewhere.example/v1".into();
        let test = super::TestModel { profile: model_b.clone(), key: String::new() };
        assert!(matches!(super::resolve_model(&db, "b", Some(test)), Err(e) if e.contains("接口已变更")));
        assert!(super::save_selection(&db, model_b, String::new()).is_err());
        assert_eq!(super::saved_profiles(&db).unwrap()[0].profile.api_url, "https://b.example/v1");
    }

    #[test]
    fn record_page_preserves_exact_curve_coordinates() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database {
            path: dir.path().join("works.sqlite3"),
            identifier: "studio.momo.music".into(),
        };
        db.init().unwrap();
        // Simulate JSON.stringify in the editor. Even a one-bit change can affect
        // the stored audio signature after opening the record in the WebView.
        let data = r#"{"id":"song","mood":{"drawMode":"waveform","waveform":[{"x":0.18518518518518517,"y":0.30000000000000004}]}}"#;
        db.open().unwrap().execute(
            "INSERT INTO works VALUES ('song', 'song', ?1, 1)",
            [data],
        ).unwrap();
        let page = super::read_record_page(&db, 1, 8).unwrap();
        let point = &page.works[0]["mood"]["waveform"][0];
        assert_eq!(point["x"].as_f64(), Some(0.18518518518518517));
        assert_eq!(point["y"].as_f64(), Some(0.30000000000000004));
        assert!(serde_json::to_string(&page).unwrap().contains(r#""x":0.18518518518518517"#));
    }

    #[test]
    fn record_pages_exclude_imports_and_follow_the_last_page_after_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database {
            path: dir.path().join("works.sqlite3"),
            identifier: "studio.momo.music".into(),
        };
        db.init().unwrap();
        let page = |p| super::read_record_page(&db, p, 8).unwrap();
        assert_eq!((page(2).page, page(2).total), (1,0));
        for n in 1..=18 {
            let mut work = serde_json::json!({"id": n});
            if n == 17 { work["midi"] = serde_json::json!({"lyrics":[]}); }
            db.open().unwrap().execute("INSERT INTO works VALUES (?1,'song',?2,7)",
                rusqlite::params![n.to_string(),work.to_string()]).unwrap();
        }
        assert_eq!(page(1).total, 17);
        let ids: Vec<_> = (1..=3).flat_map(|n| page(n).works)
            .map(|w| w["id"].as_i64().unwrap()).collect();
        assert_eq!(ids, (1..=18).rev().filter(|n| *n!=17).collect::<Vec<_>>());
        assert_eq!(page(99).works.len(),1);
        db.delete_work("1").unwrap();
        assert_eq!((page(3).page,page(3).works.len()),(2,8));
    }

    #[test]
    fn deleting_a_work_persists_and_leaves_other_works() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database {
            path: dir.path().join("works.sqlite3"),
            identifier: "studio.momo.music".into(),
        };
        db.init().unwrap();
        db.open()
            .unwrap()
            .execute_batch("INSERT INTO works VALUES ('first','First','{}',1), ('second','Second','{}',2)")
            .unwrap();

        db.delete_work("first").unwrap();
        db.delete_work("first").unwrap();

        let remaining: (i64, String) = db.open()
            .unwrap()
            .query_row("SELECT count(*), min(id) FROM works", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(remaining, (1, "second".into()));
    }
}
