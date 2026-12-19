use rusqlite::{params, Connection};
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
            || self.name.trim().is_empty()
            || self.model.trim().is_empty()
            || !["openai", "anthropic", "gemini"].contains(&self.api_protocol.as_str())
        {
            return Err("请检查名称、协议、模型和服务地址".into());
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
pub fn read_key(db: &Database, profile_id: &str) -> Result<String> {
    let id = db.open()?.query_row(
        "SELECT credential FROM profiles WHERE id=?1",
        [profile_id],
        |r| r.get::<_, String>(0),
    );
    let id = match id {
        Ok(x) => x,
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(String::new()),
        Err(e) => return Err(err(e)),
    };
    if id.is_empty() {
        return Ok(String::new());
    }
    unsafe {
        let mut cred = std::ptr::null_mut();
        if CredReadW(
            credential_name(db, &id).as_ptr(),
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
#[tauri::command]
pub fn save_profile(db: tauri::State<Database>, profile: Profile, key: String) -> Result<()> {
    use rusqlite::OptionalExtension;
    profile.validate()?;
    let mut connection = db.open()?;
    let tx = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let old: String = tx
        .query_row(
            "SELECT credential FROM profiles WHERE id=?1",
            [&profile.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .unwrap_or_default();
    let credential = if key.is_empty() {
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
        store_key(&db, &credential, &key)?;
    }
    if let Err(e) = tx.commit() {
        if !key.is_empty() {
            delete_key(&db, &credential);
        }
        return Err(err(e));
    }
    if !key.is_empty() {
        delete_key(&db, &old);
    }
    Ok(())
}
#[tauri::command]
pub fn list_profiles(db: tauri::State<Database>) -> Result<Vec<Profile>> {
    let db = db.open()?;
    let mut stmt = db
        .prepare("SELECT data FROM profiles ORDER BY active DESC,rowid DESC")
        .map_err(err)?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
    rows.map(|v| serde_json::from_str(&v.map_err(err)?).map_err(err))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::Database;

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
