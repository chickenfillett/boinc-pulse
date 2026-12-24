//! Local, private history storage for BOINC Pulse.
//!
//! Everything here lives in a single SQLite file under the app data directory.
//! Nothing is uploaded and nothing triggers notifications; the UI only reads
//! what is recorded when the user chooses to look at it.
//!
//! Sampling model:
//! - A lightweight background task records one raw snapshot per 5 minutes
//!   while a BOINC client is connected.
//! - Raw snapshots are kept for 7 days, then folded into hourly averages.
//! - Daily summaries (per host and per project) and the benchmark history are
//!   kept long-term, while task history is pruned after 90 days.

use crate::rpc::{CcState, DiskUsage};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex as AsyncMutex;

const RAW_RETENTION_SECS: i64 = 7 * 24 * 60 * 60;
const TASK_RETENTION_SECS: i64 = 90 * 24 * 60 * 60;
const MAX_DELTA_GAP_SECS: i64 = 2 * 60 * 60;
pub const SAMPLE_INTERVAL_SECS: i64 = 5 * 60;

#[derive(Debug, Clone, Serialize, Default)]
pub struct DailySummaryPoint {
    pub day: String,
    pub total_credit_end: f64,
    pub host_credit_end: f64,
    pub credit_gained: f64,
    pub user_expavg_credit: f64,
    pub host_expavg_credit: f64,
    pub tasks_completed: i64,
    pub tasks_failed: i64,
    pub disk_used_end: f64,
    pub sample_count: i64,
    pub coverage_seconds: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct HistoryOverview {
    pub host_key: String,
    pub days: Vec<DailySummaryPoint>,
    pub total_days: i64,
    pub total_gained: f64,
    pub avg_daily: f64,
    pub tasks_completed: i64,
    pub tasks_failed: i64,
    pub first_day: Option<String>,
    pub last_day: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ProjectDailyRow {
    pub day: String,
    pub project_url: String,
    pub project_name: String,
    pub credit_gained: f64,
    pub total_credit_end: f64,
    pub host_credit_end: f64,
    pub user_expavg_credit: f64,
    pub host_expavg_credit: f64,
    pub tasks_completed: i64,
    pub tasks_failed: i64,
    pub disk_usage_end: f64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ProjectHistory {
    pub project_url: String,
    pub project_name: String,
    pub daily: Vec<ProjectDailyRow>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct HistoryStats {
    pub host_key: String,
    pub db_path: String,
    pub db_size_bytes: u64,
    pub total_days: i64,
    pub sample_count: i64,
    pub task_count: i64,
    pub benchmark_count: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct BenchmarkRecord {
    pub id: i64,
    pub host_key: String,
    pub measured_at: i64,
    pub recorded_at: i64,
    pub p_ncpus: i64,
    pub fpops_per_core: f64,
    pub iops_per_core: f64,
    pub fpops_total: f64,
    pub iops_total: f64,
}

struct ProjectBaseline {
    last_ts: i64,
    user_total_credit: f64,
    njobs_success: i64,
    njobs_error: i64,
}

struct TaskKey {
    project_url: String,
    task_name: String,
}

pub struct HistoryDb {
    conn: Mutex<Connection>,
    path: PathBuf,
}

impl HistoryDb {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create history dir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("open history db: {e}"))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| format!("configure history db: {e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS host_samples (
                host_key TEXT NOT NULL,
                ts INTEGER NOT NULL,
                total_credit REAL NOT NULL,
                host_total_credit REAL NOT NULL,
                expavg_credit REAL NOT NULL,
                active_tasks INTEGER NOT NULL,
                running_tasks INTEGER NOT NULL,
                disk_used REAL NOT NULL,
                disk_free REAL NOT NULL,
                PRIMARY KEY (host_key, ts)
             );
             CREATE TABLE IF NOT EXISTS host_hourly (
                host_key TEXT NOT NULL,
                hour_ts INTEGER NOT NULL,
                total_credit REAL NOT NULL,
                host_credit REAL NOT NULL,
                expavg_credit REAL NOT NULL,
                active_tasks REAL NOT NULL,
                running_tasks REAL NOT NULL,
                disk_used REAL NOT NULL,
                disk_free REAL NOT NULL,
                sample_count INTEGER NOT NULL,
                PRIMARY KEY (host_key, hour_ts)
             );
             CREATE TABLE IF NOT EXISTS daily_summary (
                day TEXT NOT NULL,
                host_key TEXT NOT NULL,
                total_credit_end REAL NOT NULL,
                host_credit_end REAL NOT NULL,
                credit_gained REAL NOT NULL,
                user_expavg_credit REAL NOT NULL,
                host_expavg_credit REAL NOT NULL,
                tasks_completed INTEGER NOT NULL,
                tasks_failed INTEGER NOT NULL,
                disk_used_end REAL NOT NULL,
                sample_count INTEGER NOT NULL,
                coverage_seconds INTEGER NOT NULL,
                PRIMARY KEY (day, host_key)
             );
             CREATE TABLE IF NOT EXISTS project_daily (
                day TEXT NOT NULL,
                host_key TEXT NOT NULL,
                project_url TEXT NOT NULL,
                project_name TEXT NOT NULL,
                credit_gained REAL NOT NULL,
                total_credit_end REAL NOT NULL,
                host_credit_end REAL NOT NULL,
                user_expavg_credit REAL NOT NULL,
                host_expavg_credit REAL NOT NULL,
                tasks_completed INTEGER NOT NULL,
                tasks_failed INTEGER NOT NULL,
                disk_usage_end REAL NOT NULL,
                PRIMARY KEY (day, host_key, project_url)
             );
             CREATE TABLE IF NOT EXISTS project_state (
                host_key TEXT NOT NULL,
                project_url TEXT NOT NULL,
                last_ts INTEGER NOT NULL,
                user_total_credit REAL NOT NULL,
                host_total_credit REAL NOT NULL,
                njobs_success INTEGER NOT NULL,
                njobs_error INTEGER NOT NULL,
                PRIMARY KEY (host_key, project_url)
             );
             CREATE TABLE IF NOT EXISTS task_history (
                host_key TEXT NOT NULL,
                project_url TEXT NOT NULL,
                task_name TEXT NOT NULL,
                wu_name TEXT NOT NULL,
                first_seen INTEGER NOT NULL,
                last_seen INTEGER NOT NULL,
                outcome TEXT NOT NULL,
                ready_to_report INTEGER NOT NULL,
                got_server_ack INTEGER NOT NULL,
                current_cpu_time REAL NOT NULL,
                elapsed_time REAL NOT NULL,
                max_fraction REAL NOT NULL,
                PRIMARY KEY (host_key, project_url, task_name)
             );
             CREATE TABLE IF NOT EXISTS benchmark_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                host_key TEXT NOT NULL,
                measured_at INTEGER NOT NULL,
                recorded_at INTEGER NOT NULL,
                p_ncpus INTEGER NOT NULL,
                fpops_per_core REAL NOT NULL,
                iops_per_core REAL NOT NULL,
                fpops_total REAL NOT NULL,
                iops_total REAL NOT NULL,
                UNIQUE (host_key, measured_at)
             );
             CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
             );
             PRAGMA user_version = 1;",
        )
        .map_err(|e| format!("migrate history db: {e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: path.to_path_buf(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn has_sample(&self, host_key: &str, bucket_ts: i64) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM host_samples WHERE host_key = ?1 AND ts = ?2",
                params![host_key, bucket_ts],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(count > 0)
    }

    /// Record one 5-minute snapshot. Returns `true` when a new sample was stored.
    pub fn record_snapshot(
        &self,
        host_key: &str,
        now: i64,
        state: &CcState,
        disk: Option<&DiskUsage>,
    ) -> Result<bool, String> {
        let bucket_ts = now - now.rem_euclid(SAMPLE_INTERVAL_SECS);
        let mut conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let existing: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM host_samples WHERE host_key = ?1 AND ts = ?2",
                params![host_key, bucket_ts],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if existing > 0 {
            return Ok(false);
        }

        let day: String = tx
            .query_row("SELECT date(?1, 'unixepoch', 'localtime')", params![bucket_ts], |row| {
                row.get(0)
            })
            .map_err(|e| e.to_string())?;

        let total_credit: f64 = state.projects.iter().map(|p| p.user_total_credit).sum();
        let host_credit: f64 = state.projects.iter().map(|p| p.host_total_credit).sum();
        let user_expavg: f64 = state.projects.iter().map(|p| p.user_expavg_credit).sum();
        let host_expavg: f64 = state.projects.iter().map(|p| p.host_expavg_credit).sum();
        let active_tasks = state.results.iter().filter(|r| r.active_task).count() as i64;
        let running_tasks = state
            .results
            .iter()
            .filter(|r| r.active_task && r.active_task_state == 1)
            .count() as i64;
        let disk_by_project = disk
            .map(|d| {
                d.projects
                    .iter()
                    .map(|p| (p.master_url.clone(), p.disk_usage))
                    .collect::<std::collections::HashMap<_, _>>()
            })
            .unwrap_or_default();
        let disk_used: f64 = if let Some(d) = disk {
            if d.d_boinc > 0.0 {
                d.d_boinc
            } else {
                d.projects.iter().map(|p| p.disk_usage).sum()
            }
        } else {
            state.projects.iter().map(|p| p.disk_usage).sum()
        };
        let disk_free = disk.map(|d| d.d_free).unwrap_or(0.0);

        tx.execute(
            "INSERT INTO host_samples
                (host_key, ts, total_credit, host_total_credit, expavg_credit, active_tasks, running_tasks, disk_used, disk_free)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                host_key,
                bucket_ts,
                total_credit,
                host_credit,
                user_expavg,
                active_tasks,
                running_tasks,
                disk_used,
                disk_free
            ],
        )
        .map_err(|e| e.to_string())?;

        let previous_sample_ts: Option<i64> = tx
            .query_row(
                "SELECT MAX(ts) FROM host_samples WHERE host_key = ?1 AND ts < ?2",
                params![host_key, bucket_ts],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        let sample_gap = previous_sample_ts
            .map(|ts| bucket_ts - ts)
            .filter(|gap| *gap > 0 && *gap <= MAX_DELTA_GAP_SECS);
        let coverage = sample_gap.unwrap_or(0);

        let mut gained_total = 0.0;
        let mut completed_total = 0i64;
        let mut failed_total = 0i64;

        for project in &state.projects {
            let baseline: Option<ProjectBaseline> = tx
                .query_row(
                    "SELECT last_ts, user_total_credit, njobs_success, njobs_error
                     FROM project_state WHERE host_key = ?1 AND project_url = ?2",
                    params![host_key, project.master_url],
                    |row| {
                        Ok(ProjectBaseline {
                            last_ts: row.get(0)?,
                            user_total_credit: row.get(1)?,
                            njobs_success: row.get(2)?,
                            njobs_error: row.get(3)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let mut gained = 0.0;
            let mut completed = 0i64;
            let mut failed = 0i64;
            if let Some(prev) = baseline {
                let gap = bucket_ts - prev.last_ts;
                // A long gap (laptop asleep, client closed) still updates the
                // end-state, but we do not attribute hours of credit to today.
                if gap > 0 && gap <= MAX_DELTA_GAP_SECS {
                    let delta_credit = project.user_total_credit - prev.user_total_credit;
                    if delta_credit > 0.0 {
                        gained = delta_credit;
                    }
                    let delta_ok = project.njobs_success as i64 - prev.njobs_success;
                    if delta_ok > 0 {
                        completed = delta_ok;
                    }
                    let delta_err = project.njobs_error as i64 - prev.njobs_error;
                    if delta_err > 0 {
                        failed = delta_err;
                    }
                }
            }
            gained_total += gained;
            completed_total += completed;
            failed_total += failed;

            let project_disk = disk_by_project
                .get(&project.master_url)
                .copied()
                .unwrap_or(project.disk_usage);

            tx.execute(
                "INSERT INTO project_daily
                    (day, host_key, project_url, project_name, credit_gained, total_credit_end, host_credit_end,
                     user_expavg_credit, host_expavg_credit, tasks_completed, tasks_failed, disk_usage_end)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(day, host_key, project_url) DO UPDATE SET
                    project_name = excluded.project_name,
                    credit_gained = credit_gained + excluded.credit_gained,
                    total_credit_end = excluded.total_credit_end,
                    host_credit_end = excluded.host_credit_end,
                    user_expavg_credit = excluded.user_expavg_credit,
                    host_expavg_credit = excluded.host_expavg_credit,
                    tasks_completed = tasks_completed + excluded.tasks_completed,
                    tasks_failed = tasks_failed + excluded.tasks_failed,
                    disk_usage_end = excluded.disk_usage_end",
                params![
                    day,
                    host_key,
                    project.master_url,
                    project.project_name,
                    gained,
                    project.user_total_credit,
                    project.host_total_credit,
                    project.user_expavg_credit,
                    project.host_expavg_credit,
                    completed,
                    failed,
                    project_disk,
                ],
            )
            .map_err(|e| e.to_string())?;

            tx.execute(
                "INSERT INTO project_state
                    (host_key, project_url, last_ts, user_total_credit, host_total_credit, njobs_success, njobs_error)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(host_key, project_url) DO UPDATE SET
                    last_ts = excluded.last_ts,
                    user_total_credit = excluded.user_total_credit,
                    host_total_credit = excluded.host_total_credit,
                    njobs_success = excluded.njobs_success,
                    njobs_error = excluded.njobs_error",
                params![
                    host_key,
                    project.master_url,
                    bucket_ts,
                    project.user_total_credit,
                    project.host_total_credit,
                    project.njobs_success,
                    project.njobs_error,
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        // Projects removed since the previous sample: drop their baselines so
        // re-attaching later does not create a huge, fake one-day delta.
        {
            let mut stmt = tx
                .prepare("SELECT project_url FROM project_state WHERE host_key = ?1")
                .map_err(|e| e.to_string())?;
            let known: Vec<String> = stmt
                .query_map(params![host_key], |row| row.get(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            drop(stmt);
            let current: std::collections::HashSet<&str> =
                state.projects.iter().map(|p| p.master_url.as_str()).collect();
            for url in known {
                if !current.contains(url.as_str()) {
                    tx.execute(
                        "DELETE FROM project_state WHERE host_key = ?1 AND project_url = ?2",
                        params![host_key, url],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }

        tx.execute(
            "INSERT INTO daily_summary
                (day, host_key, total_credit_end, host_credit_end, credit_gained, user_expavg_credit,
                 host_expavg_credit, tasks_completed, tasks_failed, disk_used_end, sample_count, coverage_seconds)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11)
             ON CONFLICT(day, host_key) DO UPDATE SET
                total_credit_end = excluded.total_credit_end,
                host_credit_end = excluded.host_credit_end,
                credit_gained = credit_gained + excluded.credit_gained,
                user_expavg_credit = excluded.user_expavg_credit,
                host_expavg_credit = excluded.host_expavg_credit,
                tasks_completed = tasks_completed + excluded.tasks_completed,
                tasks_failed = tasks_failed + excluded.tasks_failed,
                disk_used_end = excluded.disk_used_end,
                sample_count = sample_count + 1,
                coverage_seconds = coverage_seconds + excluded.coverage_seconds",
            params![
                day,
                host_key,
                total_credit,
                host_credit,
                gained_total,
                user_expavg,
                host_expavg,
                completed_total,
                failed_total,
                disk_used,
                coverage,
            ],
        )
        .map_err(|e| e.to_string())?;

        Self::record_tasks_in_tx(&tx, host_key, bucket_ts, state)?;
        Self::record_benchmark_in_tx(
            &tx,
            host_key,
            state.host_info.p_ncpus as i64,
            state.host_info.p_fpops,
            state.host_info.p_iops,
            state.host_info.p_calculated,
            bucket_ts,
        )?;

        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    }

    fn record_tasks_in_tx(
        tx: &rusqlite::Transaction<'_>,
        host_key: &str,
        ts: i64,
        state: &CcState,
    ) -> Result<(), String> {
        let mut stmt = tx
            .prepare(
                "SELECT project_url, task_name FROM task_history
                 WHERE host_key = ?1 AND outcome = 'active'",
            )
            .map_err(|e| e.to_string())?;
        let previous_active: Vec<TaskKey> = stmt
            .query_map(params![host_key], |row| {
                Ok(TaskKey {
                    project_url: row.get(0)?,
                    task_name: row.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let current: std::collections::HashSet<(String, String)> = state
            .results
            .iter()
            .map(|r| (r.project_url.clone(), r.name.clone()))
            .collect();

        for prev in &previous_active {
            if !current.contains(&(prev.project_url.clone(), prev.task_name.clone())) {
                // A task we were tracking disappeared. ready_to_report / ack
                // means it finished; otherwise it was removed or aborted.
                tx.execute(
                    "UPDATE task_history SET outcome = CASE WHEN ready_to_report = 1 OR got_server_ack = 1
                        THEN 'completed' ELSE 'removed' END
                     WHERE host_key = ?1 AND project_url = ?2 AND task_name = ?3 AND outcome = 'active'",
                    params![host_key, prev.project_url, prev.task_name],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        for result in &state.results {
            let outcome = if result.active_task {
                "active"
            } else if result.ready_to_report || result.got_server_ack || result.state == 5 {
                "completed"
            } else {
                "removed"
            };
            let fraction = if result.fraction_done.is_finite() {
                result.fraction_done.clamp(0.0, 1.0)
            } else {
                0.0
            };
            tx.execute(
                "INSERT INTO task_history
                    (host_key, project_url, task_name, wu_name, first_seen, last_seen, outcome,
                     ready_to_report, got_server_ack, current_cpu_time, elapsed_time, max_fraction)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(host_key, project_url, task_name) DO UPDATE SET
                    wu_name = excluded.wu_name,
                    last_seen = excluded.last_seen,
                    outcome = excluded.outcome,
                    ready_to_report = excluded.ready_to_report,
                    got_server_ack = excluded.got_server_ack,
                    current_cpu_time = excluded.current_cpu_time,
                    elapsed_time = excluded.elapsed_time,
                    max_fraction = MAX(max_fraction, excluded.max_fraction)",
                params![
                    host_key,
                    result.project_url,
                    result.name,
                    result.wu_name,
                    ts,
                    outcome,
                    result.ready_to_report as i64,
                    result.got_server_ack as i64,
                    result.current_cpu_time,
                    result.elapsed_time,
                    fraction,
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn record_benchmark_in_tx(
        tx: &rusqlite::Transaction<'_>,
        host_key: &str,
        p_ncpus: i64,
        fpops: f64,
        iops: f64,
        calculated: f64,
        recorded_at: i64,
    ) -> Result<(), String> {
        if !(fpops.is_finite() && iops.is_finite() && fpops > 0.0) {
            return Ok(());
        }
        let measured_at = if calculated.is_finite() && calculated > 0.0 {
            calculated.round() as i64
        } else {
            recorded_at
        };
        let ncpus = if p_ncpus > 0 { p_ncpus } else { 1 };
        tx.execute(
            "INSERT OR IGNORE INTO benchmark_history
                (host_key, measured_at, recorded_at, p_ncpus, fpops_per_core, iops_per_core, fpops_total, iops_total)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                host_key,
                measured_at,
                recorded_at,
                ncpus,
                fpops,
                iops,
                fpops * ncpus as f64,
                iops * ncpus as f64,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn record_benchmark(
        &self,
        host_key: &str,
        p_ncpus: i64,
        fpops: f64,
        iops: f64,
        calculated: f64,
        now: i64,
    ) -> Result<Vec<BenchmarkRecord>, String> {
        {
            let mut conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            Self::record_benchmark_in_tx(
                &tx, host_key, p_ncpus, fpops, iops, calculated, now,
            )?;
            tx.commit().map_err(|e| e.to_string())?;
        }
        self.benchmark_history(host_key)
    }

    pub fn benchmark_history(&self, host_key: &str) -> Result<Vec<BenchmarkRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, host_key, measured_at, recorded_at, p_ncpus, fpops_per_core, iops_per_core,
                        fpops_total, iops_total
                 FROM benchmark_history WHERE host_key = ?1
                 ORDER BY measured_at DESC, id DESC LIMIT 20",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![host_key], |row| {
                Ok(BenchmarkRecord {
                    id: row.get(0)?,
                    host_key: row.get(1)?,
                    measured_at: row.get(2)?,
                    recorded_at: row.get(3)?,
                    p_ncpus: row.get(4)?,
                    fpops_per_core: row.get(5)?,
                    iops_per_core: row.get(6)?,
                    fpops_total: row.get(7)?,
                    iops_total: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        Ok(rows)
    }

    pub fn overview(&self, host_key: &str, days: i64) -> Result<HistoryOverview, String> {
        let conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let modifier = if days > 0 {
            Some(format!("-{} days", (days - 1).max(0)))
        } else {
            None
        };
        let mut rows_vec = Vec::new();
        let mut stmt;
        let mut rows_iter;
        if let Some(modifier) = &modifier {
            stmt = conn
                .prepare(
                    "SELECT day, total_credit_end, host_credit_end, credit_gained, user_expavg_credit,
                            host_expavg_credit, tasks_completed, tasks_failed, disk_used_end, sample_count, coverage_seconds
                     FROM daily_summary
                     WHERE host_key = ?1 AND day >= date('now', 'localtime', ?2)
                     ORDER BY day ASC",
                )
                .map_err(|e| e.to_string())?;
            rows_iter = stmt
                .query_map(params![host_key, modifier], map_daily_row)
                .map_err(|e| e.to_string())?;
        } else {
            stmt = conn
                .prepare(
                    "SELECT day, total_credit_end, host_credit_end, credit_gained, user_expavg_credit,
                            host_expavg_credit, tasks_completed, tasks_failed, disk_used_end, sample_count, coverage_seconds
                     FROM daily_summary
                     WHERE host_key = ?1
                     ORDER BY day ASC",
                )
                .map_err(|e| e.to_string())?;
            rows_iter = stmt
                .query_map(params![host_key], map_daily_row)
                .map_err(|e| e.to_string())?;
        }
        for row in rows_iter.by_ref() {
            rows_vec.push(row.map_err(|e| e.to_string())?);
        }
        drop(rows_iter);
        drop(stmt);

        let (total_days, total_gained, total_completed, total_failed, first_day, last_day): (
            i64, f64, i64, i64, Option<String>, Option<String>,
        ) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(credit_gained), 0), COALESCE(SUM(tasks_completed), 0),
                        COALESCE(SUM(tasks_failed), 0), MIN(day), MAX(day)
                 FROM daily_summary WHERE host_key = ?1",
                params![host_key],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;

        Ok(HistoryOverview {
            host_key: host_key.to_string(),
            days: rows_vec,
            total_days,
            total_gained,
            avg_daily: if total_days > 0 {
                total_gained / total_days as f64
            } else {
                0.0
            },
            tasks_completed: total_completed,
            tasks_failed: total_failed,
            first_day,
            last_day,
        })
    }

    pub fn projects(&self, host_key: &str, days: i64) -> Result<Vec<ProjectHistory>, String> {
        let conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let modifier = if days > 0 {
            Some(format!("-{} days", (days - 1).max(0)))
        } else {
            None
        };
        let mut stmt;
        let mut rows_iter;
        if let Some(modifier) = &modifier {
            stmt = conn
                .prepare(
                    "SELECT day, project_url, project_name, credit_gained, total_credit_end, host_credit_end,
                            user_expavg_credit, host_expavg_credit, tasks_completed, tasks_failed, disk_usage_end
                     FROM project_daily
                     WHERE host_key = ?1 AND day >= date('now', 'localtime', ?2)
                     ORDER BY project_name COLLATE NOCASE, day ASC",
                )
                .map_err(|e| e.to_string())?;
            rows_iter = stmt
                .query_map(params![host_key, modifier], map_project_row)
                .map_err(|e| e.to_string())?;
        } else {
            stmt = conn
                .prepare(
                    "SELECT day, project_url, project_name, credit_gained, total_credit_end, host_credit_end,
                            user_expavg_credit, host_expavg_credit, tasks_completed, tasks_failed, disk_usage_end
                     FROM project_daily
                     WHERE host_key = ?1
                     ORDER BY project_name COLLATE NOCASE, day ASC",
                )
                .map_err(|e| e.to_string())?;
            rows_iter = stmt
                .query_map(params![host_key], map_project_row)
                .map_err(|e| e.to_string())?;
        }

        let mut out: Vec<ProjectHistory> = Vec::new();
        for row in rows_iter.by_ref() {
            let row = row.map_err(|e| e.to_string())?;
            if let Some(last) = out.last_mut() {
                if last.project_url == row.project_url {
                    last.project_name = row.project_name.clone();
                    last.daily.push(row);
                    continue;
                }
            }
            out.push(ProjectHistory {
                project_url: row.project_url.clone(),
                project_name: row.project_name.clone(),
                daily: vec![row],
            });
        }
        Ok(out)
    }

    pub fn stats(&self, host_key: &str) -> Result<HistoryStats, String> {
        let conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let total_days: i64 = conn
            .query_row(
                "SELECT COUNT(DISTINCT day) FROM daily_summary WHERE host_key = ?1",
                params![host_key],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let sample_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM host_samples WHERE host_key = ?1",
                params![host_key],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let task_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM task_history WHERE host_key = ?1",
                params![host_key],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let benchmark_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM benchmark_history WHERE host_key = ?1",
                params![host_key],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        drop(conn);
        let db_size_bytes = fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0);
        Ok(HistoryStats {
            host_key: host_key.to_string(),
            db_path: self.path.to_string_lossy().to_string(),
            db_size_bytes,
            total_days,
            sample_count,
            task_count,
            benchmark_count,
        })
    }

    pub fn clear(&self, host_key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        conn.execute_batch(
            "BEGIN IMMEDIATE;
             DELETE FROM host_samples WHERE host_key = 'local' OR host_key <> '';
             DELETE FROM host_hourly;
             DELETE FROM daily_summary;
             DELETE FROM project_daily;
             DELETE FROM project_state;
             DELETE FROM task_history;
             DELETE FROM benchmark_history;
             COMMIT;",
        )
        .map_err(|e| e.to_string())?;
        let _ = host_key;
        Ok(())
    }

    /// Fold raw samples older than 7 days into hourly buckets and prune old
    /// task rows. Called hourly by the background recorder.
    pub fn rollup_and_prune(&self, host_key: &str, now: i64) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let cutoff = now - RAW_RETENTION_SECS;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        tx.execute(
            "INSERT INTO host_hourly
                (host_key, hour_ts, total_credit, host_credit, expavg_credit, active_tasks, running_tasks,
                 disk_used, disk_free, sample_count)
             SELECT host_key, (ts / 3600) * 3600, AVG(total_credit), AVG(host_total_credit),
                    AVG(expavg_credit), AVG(active_tasks), AVG(running_tasks), AVG(disk_used),
                    AVG(disk_free), COUNT(*)
             FROM host_samples
             WHERE host_key = ?1 AND ts < ?2
             GROUP BY host_key, (ts / 3600) * 3600
             ON CONFLICT(host_key, hour_ts) DO UPDATE SET
                total_credit = excluded.total_credit,
                host_credit = excluded.host_credit,
                expavg_credit = excluded.expavg_credit,
                active_tasks = excluded.active_tasks,
                running_tasks = excluded.running_tasks,
                disk_used = excluded.disk_used,
                disk_free = excluded.disk_free,
                sample_count = excluded.sample_count",
            params![host_key, cutoff],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "DELETE FROM host_samples WHERE host_key = ?1 AND ts < ?2",
            params![host_key, cutoff],
        )
        .map_err(|e| e.to_string())?;

        let task_cutoff = now - TASK_RETENTION_SECS;
        tx.execute(
            "DELETE FROM task_history WHERE last_seen < ?1",
            params![task_cutoff],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Export the current host's daily summaries, project details, benchmarks
    /// and task history as one UTF-8 CSV file. Returns its path.
    pub fn export_csv(&self, host_key: &str) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|_| "history db lock poisoned")?;
        let stamp: String = conn
            .query_row("SELECT strftime('%Y%m%d-%H%M%S', 'now', 'localtime')", [], |row| {
                row.get(0)
            })
            .map_err(|e| e.to_string())?;
        let parent = self.path.parent().unwrap_or_else(|| Path::new("."));
        let out_path = parent.join(format!("boinc-pulse-history-{stamp}.csv"));
        let mut out = String::new();
        let mut push = |fields: Vec<String>| {
            out.push_str(&fields.join(","));
            out.push('\n');
        };
        push(vec![
            "record_type", "date", "project", "task", "credit_gained", "total_credit",
            "host_credit", "tasks_completed", "tasks_failed", "coverage_seconds", "outcome",
            "cores", "fpops_per_core", "iops_per_core",
        ].into_iter().map(String::from).collect());

        {
            let mut stmt = conn
                .prepare(
                    "SELECT day, credit_gained, total_credit_end, host_credit_end, tasks_completed,
                            tasks_failed, coverage_seconds
                     FROM daily_summary WHERE host_key = ?1 ORDER BY day ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![host_key], |row| {
                    Ok(vec![
                        "daily".to_string(),
                        row.get::<_, String>(0)?,
                        String::new(),
                        String::new(),
                        format!("{:.3}", row.get::<_, f64>(1)?),
                        format!("{:.3}", row.get::<_, f64>(2)?),
                        format!("{:.3}", row.get::<_, f64>(3)?),
                        row.get::<_, i64>(4)?.to_string(),
                        row.get::<_, i64>(5)?.to_string(),
                        row.get::<_, i64>(6)?.to_string(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                    ])
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                push(row.map_err(|e| e.to_string())?);
            }
        }
        {
            let mut stmt = conn
                .prepare(
                    "SELECT day, project_name, credit_gained, total_credit_end, host_credit_end,
                            tasks_completed, tasks_failed, disk_usage_end
                     FROM project_daily WHERE host_key = ?1 ORDER BY day ASC, project_name COLLATE NOCASE",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![host_key], |row| {
                    Ok(vec![
                        "project".to_string(),
                        row.get::<_, String>(0)?,
                        csv_escape(&row.get::<_, String>(1)?),
                        String::new(),
                        format!("{:.3}", row.get::<_, f64>(2)?),
                        format!("{:.3}", row.get::<_, f64>(3)?),
                        format!("{:.3}", row.get::<_, f64>(4)?),
                        row.get::<_, i64>(5)?.to_string(),
                        row.get::<_, i64>(6)?.to_string(),
                        "0".to_string(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                    ])
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                push(row.map_err(|e| e.to_string())?);
            }
        }
        {
            let mut stmt = conn
                .prepare(
                    "SELECT strftime('%Y-%m-%d %H:%M:%S', measured_at, 'unixepoch', 'localtime'),
                            p_ncpus, fpops_per_core, iops_per_core
                     FROM benchmark_history WHERE host_key = ?1 ORDER BY measured_at ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![host_key], |row| {
                    Ok(vec![
                        "benchmark".to_string(),
                        row.get::<_, String>(0)?,
                        String::new(),
                        String::new(),
                        "0".to_string(),
                        "0".to_string(),
                        "0".to_string(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        row.get::<_, i64>(1)?.to_string(),
                        format!("{:.3}", row.get::<_, f64>(2)?),
                        format!("{:.3}", row.get::<_, f64>(3)?),
                    ])
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                push(row.map_err(|e| e.to_string())?);
            }
        }
        {
            let mut stmt = conn
                .prepare(
                    "SELECT strftime('%Y-%m-%d %H:%M:%S', last_seen, 'unixepoch', 'localtime'),
                            project_url, task_name, outcome
                     FROM task_history WHERE host_key = ?1 ORDER BY last_seen DESC LIMIT 5000",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![host_key], |row| {
                    Ok(vec![
                        "task".to_string(),
                        row.get::<_, String>(0)?,
                        csv_escape(&row.get::<_, String>(1)?),
                        csv_escape(&row.get::<_, String>(2)?),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        row.get::<_, String>(3)?,
                        String::new(),
                        String::new(),
                        String::new(),
                    ])
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                push(row.map_err(|e| e.to_string())?);
            }
        }

        fs::write(&out_path, out).map_err(|e| format!("write csv: {e}"))?;
        Ok(out_path.to_string_lossy().to_string())
    }
}

fn map_daily_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DailySummaryPoint> {
    Ok(DailySummaryPoint {
        day: row.get(0)?,
        total_credit_end: row.get(1)?,
        host_credit_end: row.get(2)?,
        credit_gained: row.get(3)?,
        user_expavg_credit: row.get(4)?,
        host_expavg_credit: row.get(5)?,
        tasks_completed: row.get(6)?,
        tasks_failed: row.get(7)?,
        disk_used_end: row.get(8)?,
        sample_count: row.get(9)?,
        coverage_seconds: row.get(10)?,
    })
}

fn map_project_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectDailyRow> {
    Ok(ProjectDailyRow {
        day: row.get(0)?,
        project_url: row.get(1)?,
        project_name: row.get(2)?,
        credit_gained: row.get(3)?,
        total_credit_end: row.get(4)?,
        host_credit_end: row.get(5)?,
        user_expavg_credit: row.get(6)?,
        host_expavg_credit: row.get(7)?,
        tasks_completed: row.get(8)?,
        tasks_failed: row.get(9)?,
        disk_usage_end: row.get(10)?,
    })
}

fn csv_escape(value: &str) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Background sampler. Ticks every 5 seconds but only writes once per
/// 5-minute bucket, so a fresh connection produces its first point promptly
/// and idle ticks do not touch BOINC RPC.
pub async fn run_recorder(
    client: Arc<AsyncMutex<Option<crate::rpc::RpcClient>>>,
    host_key: Arc<AsyncMutex<String>>,
    db: Arc<HistoryDb>,
) {
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tick.tick().await;
        let host = host_key.lock().await.clone();
        let now = unix_now();
        let bucket = now - now.rem_euclid(SAMPLE_INTERVAL_SECS);
        if matches!(db.has_sample(&host, bucket), Ok(true)) {
            continue;
        }
        let snapshot = {
            let guard = client.lock().await;
            if let Some(rpc) = guard.as_ref() {
                match rpc.get_state().await {
                    Ok(state) => {
                        let disk = rpc.get_disk_usage().await.ok();
                        Some((state, disk))
                    }
                    Err(_) => None,
                }
            } else {
                None
            }
        };
        if let Some((state, disk)) = snapshot {
            let _ = db.record_snapshot(&host, bucket, &state, disk.as_ref());
        }
        if now.rem_euclid(3600) < 5 {
            let _ = db.rollup_and_prune(&host, now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{HostInfo, Project, TaskResult};

    fn temp_db() -> HistoryDb {
        static NEXT_ID: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "boinc-pulse-history-test-{}-{}-{}.db",
            std::process::id(),
            unix_now(),
            NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        let _ = fs::remove_file(&path);
        HistoryDb::open(&path).unwrap()
    }

    fn state(credit: f64, host_credit: f64, ok: i32, err: i32, fpops: f64) -> CcState {
        CcState {
            projects: vec![Project {
                master_url: "https://example.com/".into(),
                project_name: "Example".into(),
                user_total_credit: credit,
                host_total_credit: host_credit,
                user_expavg_credit: 10.0,
                host_expavg_credit: 5.0,
                njobs_success: ok,
                njobs_error: err,
                disk_usage: 100.0,
                ..Default::default()
            }],
            results: vec![TaskResult {
                name: "task-1".into(),
                project_url: "https://example.com/".into(),
                active_task: true,
                active_task_state: 1,
                fraction_done: 0.4,
                ..Default::default()
            }],
            host_info: HostInfo {
                p_ncpus: 4,
                p_fpops: fpops,
                p_iops: 8.0e9,
                p_calculated: 1_700_000_000.0,
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn records_deltas_and_dedupes_bucket() {
        let db = temp_db();
        let t = 1_800_000_000i64; // arbitrary epoch; day computed by SQLite
        assert!(db
            .record_snapshot("local", t, &state(100.0, 50.0, 2, 0, 3.0e9), None)
            .unwrap());
        assert!(!db
            .record_snapshot("local", t + 30, &state(100.0, 50.0, 2, 0, 3.0e9), None)
            .unwrap());
        assert!(db
            .record_snapshot("local", t + 300, &state(125.0, 60.0, 3, 1, 3.0e9), None)
            .unwrap());

        let ov = db.overview("local", 0).unwrap();
        assert_eq!(ov.days.len(), 1);
        assert_eq!(ov.days[0].credit_gained, 25.0);
        assert_eq!(ov.days[0].tasks_completed, 1);
        assert_eq!(ov.days[0].tasks_failed, 1);
        assert_eq!(ov.days[0].sample_count, 2);
        assert_eq!(ov.days[0].coverage_seconds, 300);

        let projects = db.projects("local", 0).unwrap();
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].daily[0].credit_gained, 25.0);

        let benches = db.benchmark_history("local").unwrap();
        assert_eq!(benches.len(), 1);
        assert_eq!(benches[0].fpops_total, 12.0e9);
    }

    #[test]
    fn ignores_delta_across_long_gap() {
        let db = temp_db();
        let t = 1_800_000_000i64;
        db.record_snapshot("local", t, &state(100.0, 50.0, 2, 0, 3.0e9), None)
            .unwrap();
        db.record_snapshot("local", t + 10_000, &state(500.0, 250.0, 9, 0, 3.0e9), None)
            .unwrap();
        let ov = db.overview("local", 0).unwrap();
        assert_eq!(ov.total_gained, 0.0);
        assert_eq!(ov.days.last().unwrap().total_credit_end, 500.0);
    }

    #[test]
    fn marks_task_completed_when_it_disappears() {
        let db = temp_db();
        let t = 1_800_000_000i64;
        let mut st = state(100.0, 50.0, 2, 0, 3.0e9);
        db.record_snapshot("local", t, &st, None).unwrap();
        st.results.clear();
        db.record_snapshot("local", t + 300, &st, None).unwrap();
        let conn = db.conn.lock().unwrap();
        let outcome: String = conn
            .query_row("SELECT outcome FROM task_history LIMIT 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(outcome, "removed");
    }

    #[test]
    fn benchmark_records_are_deduped_by_measurement_time() {
        let db = temp_db();
        let a = db
            .record_benchmark("local", 8, 3.0e9, 6.0e9, 1_700_000_000.0, 1_800_000_000)
            .unwrap();
        let b = db
            .record_benchmark("local", 8, 3.2e9, 6.2e9, 1_700_000_000.0, 1_800_000_100)
            .unwrap();
        assert_eq!(a.len(), 1);
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].fpops_per_core, 3.0e9);
    }
}