//! Find supported CLIs even when Finder gave Book only the system PATH.
//! A scan never starts an AI CLI. Preserve the path to launchers and symlinks:
//! e.g. DeepSeek's launcher sets up the embedded Node environment itself.
use crate::documents::{error, Result};
use std::{
    collections::HashMap,
    env,
    ffi::{CString, OsStr},
    fs,
    io::Read,
    os::unix::{ffi::OsStrExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

pub const KINDS: [&str; 3] = ["claude", "codex", "dsh"];

pub fn executable(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() || path.to_str().is_none() {
        return false;
    }
    CString::new(path.as_os_str().as_bytes())
        .is_ok_and(|p| unsafe { libc::access(p.as_ptr(), libc::X_OK) == 0 })
}

pub struct Candidate {
    pub path: PathBuf,
    pub source: &'static str,
}

#[derive(Default)]
pub struct Paths {
    pub dirs: Vec<PathBuf>,
    pub found: HashMap<&'static str, Candidate>,
}

// Reuse exactly the same resolution for the settings view, model discovery and
// writing requests. Refresh on runtime_list, not on every speaker's turn.
#[derive(Default)]
pub struct Locator(Mutex<Option<Arc<Paths>>>);
impl Locator {
    pub fn snapshot(&self, refresh: bool) -> Result<Arc<Paths>> {
        if !refresh {
            if let Some(paths) = self.0.lock().map_err(error)?.as_ref() {
                return Ok(paths.clone());
            }
        }
        let paths = Arc::new(Paths::scan());
        *self.0.lock().map_err(error)? = Some(paths.clone());
        Ok(paths)
    }
}

fn version_dirs(root: &Path, suffix: &str) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return vec![];
    };
    let mut paths: Vec<_> = entries
        .take(128)
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?.trim_start_matches('v');
            let version: Vec<u32> = name
                .split('.')
                .map(str::parse)
                .collect::<std::result::Result<_, _>>()
                .ok()?;
            Some((version, entry.path().join(suffix)))
        })
        .collect();
    paths.sort_unstable_by(|a, b| b.cmp(a));
    paths.into_iter().take(24).map(|(_, p)| p).collect()
}

const APP_COMMANDS: &[(&str, &str, &str)] = &[
    (
        "codex",
        "Codex.app/Contents/Resources/codex-cli/bin/codex",
        "Codex 桌面版",
    ),
    (
        "codex",
        "Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
        "Codex 桌面版",
    ),
    (
        "codex",
        "Codex.app/Contents/Resources/codex",
        "Codex 桌面版",
    ),
    (
        "claude",
        "Claude Code URL Handler.app/Contents/MacOS/claude",
        "Claude Code",
    ),
    (
        "claude",
        "Claude.app/Contents/Resources/claude",
        "Claude 桌面版",
    ),
    (
        "dsh",
        "DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
        "DeepSeek Harness 桌面版",
    ),
];

impl Paths {
    pub fn scan() -> Self {
        let home = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute());
        let mut roots = vec![];
        if let Some(home) = &home {
            roots.push(home.join("Applications"));
        }
        roots.push("/Applications".into());
        let mut search = Self::default();
        let path = env::var_os("PATH").unwrap_or_default();
        for dir in env::split_paths(&path) {
            search.add_dir(dir);
        }
        for name in ["NVM_BIN", "PNPM_HOME"] {
            if let Some(dir) = env::var_os(name) {
                search.add_dir(dir.into());
            }
        }
        for name in [
            "VOLTA_HOME",
            "BUN_INSTALL",
            "NPM_CONFIG_PREFIX",
            "npm_config_prefix",
            "CARGO_HOME",
        ] {
            if let Some(dir) = env::var_os(name) {
                search.add_dir(PathBuf::from(dir).join("bin"));
            }
        }
        if let Some(home) = &home {
            search.user_dirs(home);
        }
        for dir in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/opt/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ] {
            search.add_dir(dir.into());
        }
        search.search(&roots);
        if search.found.len() < KINDS.len() {
            if let Some(home) = home {
                let shell = env::var_os("SHELL")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| "/bin/zsh".into());
                for dir in shell_dirs(&shell, &home) {
                    search.add_dir(dir);
                }
                search.search(&[]);
            }
        }
        search
    }

    fn add_dir(&mut self, dir: PathBuf) {
        if dir.is_absolute()
            && !dir.as_os_str().as_bytes().contains(&b':')
            && !self.dirs.contains(&dir)
        {
            self.dirs.push(dir);
        }
    }
    fn user_dirs(&mut self, home: &Path) {
        for path in [
            ".local/bin",
            ".bun/bin",
            ".npm-global/bin",
            "bin",
            ".volta/bin",
            "Library/pnpm",
            ".local/share/pnpm",
            ".asdf/shims",
            ".local/share/mise/shims",
            ".yarn/bin",
            ".npm/bin",
            ".cargo/bin",
            ".claude/local",
            ".codex/bin",
        ] {
            self.add_dir(home.join(path));
        }
        for (root, suffix) in [
            (".nvm/versions/node", "bin"),
            (".local/share/fnm/node-versions", "installation/bin"),
            (
                "Library/Application Support/fnm/node-versions",
                "installation/bin",
            ),
            (".local/share/mise/installs/node", "bin"),
            (".asdf/installs/nodejs", "bin"),
        ] {
            for dir in version_dirs(&home.join(root), suffix) {
                self.add_dir(dir);
            }
        }
    }
    fn search(&mut self, applications: &[PathBuf]) {
        for kind in KINDS {
            if self.found.contains_key(kind) {
                continue;
            }
            let command = self.dirs.iter().find_map(|dir| {
                let path = dir.join(kind);
                if !executable(&path) {
                    return None;
                }
                // 'dsh' is also the name of an unrelated distributed-shell package.
                if kind == "dsh"
                    && (dir == Path::new("/usr/bin")
                        || path
                            .canonicalize()
                            .is_ok_and(|p| p.to_string_lossy().contains("/Cellar/dsh/")))
                {
                    return None;
                }
                let source = if dir.starts_with("/opt/homebrew") || dir.starts_with("/usr/local") {
                    "本机安装"
                } else if dir.starts_with("/Applications") {
                    "应用内置命令"
                } else {
                    "本机命令"
                };
                Some(Candidate { path, source })
            });
            if let Some(candidate) = command {
                self.found.insert(kind, candidate);
                continue;
            }
            for root in applications {
                if let Some((path, source)) = APP_COMMANDS
                    .iter()
                    .filter(|(provider, _, _)| *provider == kind)
                    .map(|(_, suffix, source)| (root.join(suffix), *source))
                    .find(|(p, _)| executable(p))
                {
                    self.found.insert(kind, Candidate { path, source });
                    break;
                }
            }
        }
    }
}

// Login and interactive startup files can supply custom PATH prefixes. Only ask
// a system shell for PATH, with a fixed command in HOME, never a book directory.
// Bound both the output and wait so slow or noisy shell plugins can't stall Book.
fn shell_dirs(shell: &Path, home: &Path) -> Vec<PathBuf> {
    if !matches!(shell.to_str(), Some("/bin/zsh" | "/bin/bash" | "/bin/sh")) {
        return vec![];
    }
    let mut cmd = Command::new(shell);
    cmd.current_dir(home)
        .env("HOME", home)
        .env("ZDOTDIR", home)
        .args(["-ilc", r#"printf '\000BOOK_PATH\000%s\000' "$PATH""#]);
    read_shell_path(cmd, Duration::from_millis(1500))
}

fn read_shell_path(mut cmd: Command, timeout: Duration) -> Vec<PathBuf> {
    let Ok(mut child) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
    else {
        return vec![];
    };
    let pipe = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = pipe.take(65536).read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let data = rx.recv_timeout(timeout).unwrap_or_default();
    if child.try_wait().ok().flatten().is_none() {
        crate::agents::kill_group(child.id());
        let _ = child.wait();
    }
    let mut fields = data.split(|&b| b == 0);
    if !fields.any(|v| v == b"BOOK_PATH") {
        return vec![];
    }
    let Some(path) = fields.next() else {
        return vec![];
    };
    if fields.next().is_none() {
        return vec![];
    }
    env::split_paths(OsStr::from_bytes(path))
        .filter(|p| p.is_absolute())
        .take(128)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn launcher(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        symlink("/bin/sh", path).unwrap();
    }

    #[test]
    fn finds_bundled_launchers_and_prefers_explicit_command_dirs() {
        let folder = tempfile::tempdir().unwrap();
        let apps = folder.path().join("Applications");
        let roots = [apps.clone()];
        let mut paths = Paths::default();
        let bin = folder.path().join("工具 bin");
        paths.add_dir(bin.clone());
        paths.search(&roots);
        assert!(paths.found.is_empty());
        for (kind, suffix) in [
            ("codex", "Codex.app/Contents/Resources/codex-cli/bin/codex"),
            (
                "claude",
                "Claude Code URL Handler.app/Contents/MacOS/claude",
            ),
            (
                "dsh",
                "DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
            ),
        ] {
            launcher(&apps.join(suffix));
            paths.search(&roots);
            assert_eq!(paths.found[kind].path, apps.join(suffix));
        }
        launcher(&bin.join("codex"));
        let mut updated = Paths::default();
        updated.add_dir(bin.clone());
        updated.search(&roots);
        assert_eq!(updated.found["codex"].path, bin.join("codex"));
        assert_eq!(updated.found["dsh"].source, "DeepSeek Harness 桌面版");
    }

    #[test]
    fn skips_non_executables_and_uses_latest_installed_node_version() {
        let folder = tempfile::tempdir().unwrap();
        let home = folder.path();
        let bin = home.join(".local/bin");
        fs::create_dir_all(bin.join("codex")).unwrap();
        fs::write(bin.join("claude"), b"not executable").unwrap();
        symlink(home.join("missing"), bin.join("dsh")).unwrap();
        for version in ["v9.1", "v24.3", "v24.11"] {
            launcher(&home.join(format!(".nvm/versions/node/{version}/bin/codex")));
        }
        let mut paths = Paths::default();
        paths.add_dir("relative".into());
        paths.add_dir(".".into());
        assert!(paths.dirs.is_empty());
        paths.user_dirs(home);
        paths.search(&[]);
        assert_eq!(paths.found.len(), 1);
        assert_eq!(
            paths.found["codex"].path,
            home.join(".nvm/versions/node/v24.11/bin/codex")
        );
    }

    #[test]
    fn terminal_only_commands_survive_noisy_zsh_startup_and_spaces() {
        let folder = tempfile::tempdir().unwrap();
        let home = folder.path();
        let bin = home.join("独立 目录");
        launcher(&bin.join("claude"));
        fs::write(
            home.join(".zshrc"),
            "echo 'Welcome!'\nexport PATH=\"$HOME/独立 目录:$PATH\"\n",
        )
        .unwrap();
        let mut paths = Paths::default();
        for dir in shell_dirs(Path::new("/bin/zsh"), home) {
            paths.add_dir(dir);
        }
        paths.search(&[]);
        assert_eq!(paths.found["claude"].path, bin.join("claude"));
    }

    #[test]
    fn stalled_shell_is_bounded() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exec /bin/sleep 12"]);
        let start = std::time::Instant::now();
        assert!(read_shell_path(command, Duration::from_millis(100)).is_empty());
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
