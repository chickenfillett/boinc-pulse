//! Discovery of BOINC client binary and data directory.
//!
//! The bundled installer ships an official BOINC core client under
//! `<exe_dir>/resources/backend/boinc.exe`. When a real BOINC installation is
//! already present (including a Windows service install on a non-C drive), we
//! prefer it so both clients share the same running daemon and data directory.

use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
#[cfg(target_os = "windows")]
use winreg::RegKey;

fn exists_file(p: &str) -> bool {
    Path::new(p).is_file()
}

/// Extract the executable path from a Windows service `ImagePath` value such as
/// `"D:\Program Files\BOINC\boinc.exe" -daemon`.
#[cfg(target_os = "windows")]
fn exe_from_command_line(raw: &str) -> Option<String> {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix('"') {
        let end = rest.find('"')?;
        return Some(rest[..end].to_string());
    }
    let end = s.to_ascii_lowercase().find(".exe")? + 4;
    Some(s[..end].trim().to_string())
}

/// BOINC executable registered as the Windows `BOINC` service, if any.
#[cfg(target_os = "windows")]
fn service_boinc_exe() -> Option<String> {
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SYSTEM\CurrentControlSet\Services\BOINC")
        .ok()?;
    let image_path: String = key.get_value("ImagePath").ok()?;
    let exe = exe_from_command_line(&image_path)?;
    exists_file(&exe).then_some(exe)
}

#[cfg(not(target_os = "windows"))]
fn service_boinc_exe() -> Option<String> {
    None
}

/// BOINC core client shipped with BOINC Pulse.
pub fn bundled_boinc_exe() -> Option<String> {
    let bin = if cfg!(target_os = "windows") {
        "boinc.exe"
    } else {
        "boinc"
    };
    let exe_dir = std::env::current_exe().ok()?;
    let parent = exe_dir.parent()?;
    for rel in [
        PathBuf::from("resources").join("backend").join(bin),
        PathBuf::from("backend").join(bin),
    ] {
        let candidate = parent.join(rel);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    None
}

/// Registry-configured BOINC install directory on Windows.
#[cfg(target_os = "windows")]
fn registry_boinc_exe() -> Option<String> {
    for (root, subkey) in [
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\BOINC"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\BOINC"),
        (HKEY_CURRENT_USER, r"SOFTWARE\BOINC"),
    ] {
        if let Ok(key) = RegKey::predef(root).open_subkey(subkey) {
            for name in ["InstallDir", "install_dir"] {
                if let Ok(dir) = key.get_value::<String, _>(name) {
                    let candidate = Path::new(&dir).join("boinc.exe");
                    if candidate.is_file() {
                        return Some(candidate.to_string_lossy().to_string());
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn registry_boinc_exe() -> Option<String> {
    None
}

/// Resolve the BOINC client executable path.
///
/// When `client_dir` is empty, tries installed/service BOINC first, then the
/// bundled core client, so an existing BOINC installation is reused without
/// launching a second daemon against the same data directory.
pub fn resolve_boinc_exe(client_dir: &str) -> Result<String, String> {
    let bin_name = if cfg!(target_os = "windows") {
        "boinc.exe"
    } else {
        "boinc"
    };

    if client_dir.is_empty() {
        let mut candidates: Vec<String> = Vec::new();
        if cfg!(target_os = "windows") {
            if let Some(exe) = service_boinc_exe() {
                candidates.push(exe);
            }
            if let Some(exe) = registry_boinc_exe() {
                candidates.push(exe);
            }
            candidates.push(r"C:\Program Files\BOINC\boinc.exe".to_string());
            candidates.push(r"D:\Program Files\BOINC\boinc.exe".to_string());
        } else if cfg!(target_os = "macos") {
            candidates.extend([
                "/Applications/BOINCManager.app/Contents/Resources/boinc".to_string(),
                "/Library/Application Support/BOINC Data/boinc".to_string(),
                "/opt/homebrew/bin/boinc".to_string(),
                "/usr/local/bin/boinc".to_string(),
            ]);
        } else {
            candidates.push("/usr/bin/boinc".to_string());
        }
        if let Some(exe) = bundled_boinc_exe() {
            candidates.push(exe);
        }

        for candidate in &candidates {
            if exists_file(candidate) {
                return Ok(candidate.clone());
            }
        }

        let tried = candidates.join(", ");
        return Err(format!("BOINC client not found (tried: {tried})"));
    }

    let p = Path::new(client_dir);
    let exe_path = if p.is_file() {
        client_dir.to_string()
    } else {
        p.join(bin_name).to_string_lossy().to_string()
    };

    if !exists_file(&exe_path) {
        return Err(format!("BOINC client not found at {exe_path}"));
    }

    Ok(exe_path)
}

#[cfg(target_os = "windows")]
fn registry_data_dir() -> Option<String> {
    for (root, subkey) in [
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\BOINC"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\BOINC"),
        (HKEY_CURRENT_USER, r"SOFTWARE\BOINC"),
    ] {
        if let Ok(key) = RegKey::predef(root).open_subkey(subkey) {
            for name in ["DataDir", "data_dir"] {
                if let Ok(dir) = key.get_value::<String, _>(name) {
                    if !dir.trim().is_empty() && Path::new(&dir).is_dir() {
                        return Some(dir);
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn registry_data_dir() -> Option<String> {
    None
}

/// Score how much real BOINC state a candidate data directory holds.
///
/// A freshly created empty `client_state.xml` must never outrank a directory
/// containing existing projects, credentials or credit history.
fn data_dir_score(dir: &str) -> i32 {
    let state = Path::new(dir).join("client_state.xml");
    if !state.is_file() {
        return 0;
    }
    let mut score = 2;
    if let Ok(text) = std::fs::read_to_string(&state) {
        if text.contains("<project>") || text.contains("<account>") {
            score += 10;
        }
        if text.contains("<host_info>") {
            score += 1;
        }
    }
    if Path::new(dir).join("gui_rpc_auth.cfg").is_file() {
        score += 1;
    }
    if Path::new(dir)
        .join("time_stats_log")
        .metadata()
        .map(|m| m.len() > 100)
        .unwrap_or(false)
    {
        score += 3;
    }
    if Path::new(dir).join("slots").is_dir() {
        score += 2;
    }
    score
}

/// Detect the BOINC data directory containing existing projects/credentials.
///
/// On Windows BOINC places its data directory on the same volume as the core
/// client (`<drive>:\ProgramData\BOINC`), which is not always `C:`. Candidates
/// are ranked by real data content rather than drive-letter order.
pub fn detect_boinc_data_dir() -> String {
    if cfg!(target_os = "windows") {
        let mut candidates: Vec<String> = Vec::new();

        if let Some(dir) = registry_data_dir() {
            candidates.push(dir);
        }

        if let Some(exe) = service_boinc_exe() {
            if let Some(volume) = Path::new(&exe).components().next() {
                let root = volume.as_os_str().to_string_lossy();
                candidates.push(format!(r"{root}\ProgramData\BOINC"));
            }
        }

        if let Ok(program_data) = std::env::var("PROGRAMDATA") {
            candidates.push(format!(r"{program_data}\BOINC"));
        }
        for drive in 'C'..='Z' {
            candidates.push(format!(r"{drive}:\ProgramData\BOINC"));
        }

        let mut seen = std::collections::HashSet::new();
        candidates.retain(|c| seen.insert(c.to_ascii_lowercase()));

        let mut best: Option<(i32, usize, String)> = None;
        for (idx, candidate) in candidates.iter().enumerate() {
            let score = data_dir_score(candidate);
            if score > 0 {
                eprintln!("Boinc Pulse: candidate {candidate} (score {score})");
            }
            if score <= 0 {
                continue;
            }
            let better = match &best {
                None => true,
                Some((best_score, best_idx, _)) => {
                    score > *best_score || (score == *best_score && idx < *best_idx)
                }
            };
            if better {
                best = Some((score, idx, candidate.clone()));
            }
        }

        if let Some((score, _, dir)) = best {
            eprintln!("Boinc Pulse: data directory {} (score {score})", dir);
            return dir;
        }
        let fallback = candidates
            .first()
            .cloned()
            .unwrap_or_else(|| r"C:\ProgramData\BOINC".to_string());
        eprintln!("Boinc Pulse: no existing BOINC data found, using {fallback}");
        return fallback;
    }

    if cfg!(target_os = "macos") {
        "/Library/Application Support/BOINC Data".to_string()
    } else {
        "/var/lib/boinc-client".to_string()
    }
}
