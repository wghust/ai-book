use crate::documents::{error, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Serialize, Default)]
pub struct Catalog {
    items: Vec<Model>,
    notice: Option<String>,
}
#[derive(Serialize)]
struct Model {
    id: String,
    name: String,
}
pub fn valid(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 240
        && !id.starts_with('-')
        && !id.chars().any(|c| c.is_control() || c.is_whitespace())
}
impl Catalog {
    fn add(&mut self, id: &str, name: &str) {
        if valid(id) && !self.items.iter().any(|m| m.id == id) {
            self.items.push(Model {
                id: id.to_owned(),
                name: if name.is_empty() { id } else { name }
                    .chars()
                    .take(120)
                    .collect(),
            })
        }
    }
    fn parse(&mut self, rows: &Value) {
        if let Some(rows) = rows.as_array() {
            for r in rows {
                if r["hidden"] == true || r["visibility"] == "hide" {
                    continue;
                }
                let Some(id) = ["model", "value", "slug", "id"]
                    .iter()
                    .find_map(|k| r[k].as_str())
                else {
                    continue;
                };
                let name = r["displayName"]
                    .as_str()
                    .or_else(|| r["display_name"].as_str())
                    .unwrap_or(id);
                if id != "default" {
                    self.add(id, name)
                }
            }
        }
    }
}
fn json_file(path: PathBuf) -> Value {
    fs::File::open(path)
        .ok()
        .and_then(|f| serde_json::from_reader(f.take(8_000_000)).ok())
        .unwrap_or_default()
}
fn config_dir(var: &str, name: &str) -> Option<PathBuf> {
    env::var_os(var)
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(name)))
}
fn claude_settings(out: &mut Catalog, settings: &Value) {
    if let Some(allowed) = settings["availableModels"].as_array() {
        out.items.clear();
        for id in allowed.iter().filter_map(Value::as_str) {
            out.add(id, id)
        }
        return;
    }
    if let Some(id) = settings["model"].as_str() {
        out.add(id, id)
    }
    for key in [
        "ANTHROPIC_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        "ANTHROPIC_DEFAULT_FABLE_MODEL",
        "ANTHROPIC_CUSTOM_MODEL_OPTION",
    ] {
        if let Some(id) = settings["env"][key].as_str() {
            out.add(id, id)
        }
        if let Ok(id) = env::var(key) {
            out.add(&id, &id)
        }
    }
}
pub fn discover(program: &Path, kind: &str, dirs: Vec<PathBuf>) -> Result<Catalog> {
    let mut out = Catalog::default();
    if !matches!(kind, "codex" | "claude") {
        return Ok(out);
    }
    let result = probe(&mut out, program, kind, dirs);
    if result.is_err() || out.items.is_empty() {
        if kind == "codex" {
            if let Some(dir) = config_dir("CODEX_HOME", ".codex") {
                out.parse(&json_file(dir.join("models_cache.json"))["models"])
            }
        } else {
            for name in ["opus", "sonnet", "haiku"] {
                out.add(name, name)
            }
        }
        out.notice = Some("未取得实时列表，显示本机缓存或配置。也可输入模型 ID。".into());
    }
    if kind == "claude" {
        if let Some(dir) = config_dir("CLAUDE_CONFIG_DIR", ".claude") {
            claude_settings(&mut out, &json_file(dir.join("settings.json")));
        }
    }
    Ok(out)
}

// Only initialize the protocol. Never send a writing turn or open the book as cwd.
fn probe(out: &mut Catalog, program: &Path, kind: &str, mut dirs: Vec<PathBuf>) -> Result<()> {
    let work = tempfile::tempdir().map_err(error)?;
    let mut cmd = Command::new(program);
    if kind == "codex" {
        cmd.args(["app-server", "--listen", "stdio://"]);
    } else {
        cmd.args([
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--tools",
            "",
        ]);
    }
    if let Some(parent) = program.parent() {
        dirs.insert(0, parent.to_owned())
    }
    let mut child = cmd
        .env("PATH", env::join_paths(dirs).map_err(error)?)
        .current_dir(work.path())
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(error)?;
    let result = (|| {
        let mut input = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::sync_channel(8);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout.take(8_000_000))
                .lines()
                .map_while(std::result::Result::ok)
            {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let mut send = |v: Value| writeln!(input, "{v}").map_err(error);
        if kind == "codex" {
            send(
                json!({"method":"initialize","id":1,"params":{"clientInfo":{"name":"book","version":env!("CARGO_PKG_VERSION")}}}),
            )?;
        } else {
            send(
                json!({"type":"control_request","request_id":"book-models","request":{"subtype":"initialize"}}),
            )?;
        }
        let end = Instant::now() + Duration::from_secs(10);
        while Instant::now() < end {
            let line = rx
                .recv_timeout(end.saturating_duration_since(Instant::now()))
                .map_err(error)?;
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if kind == "claude" {
                if v["type"] == "control_response" && v["response"]["request_id"] == "book-models" {
                    out.parse(&v["response"]["response"]["models"]);
                    return Ok(());
                }
            } else if v["id"] == 1 {
                if v.get("error").is_some() {
                    break;
                }
                send(json!({"method":"initialized"}))?;
                send(
                    json!({"id":2,"method":"model/list","params":{"limit":100,"includeHidden":false}}),
                )?;
            } else if v["id"] == 2 {
                if v.get("error").is_some() {
                    break;
                }
                out.parse(&v["result"]["data"]);
                let Some(cursor) = v["result"]["nextCursor"].as_str().filter(|c| !c.is_empty())
                else {
                    return Ok(());
                };
                send(
                    json!({"id":2,"method":"model/list","params":{"limit":100,"cursor":cursor,"includeHidden":false}}),
                )?;
            }
        }
        Err("无法读取模型".into())
    })();
    super::agents::kill_group(child.id());
    let _ = child.wait();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_providers_and_respects_configured_choices() {
        let mut c = Catalog::default();
        c.parse(&json!([{"model":"custom-a","displayName":"A"},{"model":"b","hidden":true},{"value":"sonnet"},{"slug":"custom-a"}]));
        assert_eq!(c.items.len(), 2);
        claude_settings(
            &mut c,
            &json!({"availableModels":["sonnet","opus"],"env":{"ANTHROPIC_MODEL":"a"}}),
        );
        assert_eq!(c.items[1].id, "opus");
        assert_eq!(c.items.len(), 2);
        assert!(!valid("--help"));
    }
    #[test]
    #[ignore = "Requires local CLIs. Only checks the initialization protocol."]
    fn local_cli_models() {
        let paths = crate::runtime_paths::Paths::scan();
        for kind in ["codex", "claude"] {
            let mut c = Catalog::default();
            probe(&mut c, &paths.found[kind].path, kind, paths.dirs.clone()).unwrap();
            println!("{}: {} models", kind, c.items.len());
            assert!(!c.items.is_empty());
        }
    }
}
