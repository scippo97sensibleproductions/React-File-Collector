// Fast recursive directory scan for the file tree.
//
// One parallel walk (ignore crate) honors the project's .gitignore files,
// the user's global gitignore patterns, and a built-in noise skip list.
// Ignored directories are pruned, so huge generated trees (Unity Library,
// Documentation mirrors, node_modules, ...) are never descended into.

use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use ignore::gitignore::GitignoreBuilder;
use ignore::{WalkBuilder, WalkState};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Serialize)]
pub struct TreeNode {
    pub value: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<TreeNode>>,
}

#[derive(Serialize)]
pub struct FileEntry {
    pub label: String,
    pub value: String,
}

#[derive(Serialize)]
pub struct ScanResult {
    pub tree: Vec<TreeNode>,
    pub files: Vec<FileEntry>,
}

// Always pruned, regardless of gitignore state: VCS internals, dependency
// caches and IDE noise that a file collector never needs to descend into.
const BUILTIN_SKIP: &[&str] = &[
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    ".idea",
    ".vscode",
    ".vs",
    "target",
    "__pycache__",
    ".venv",
    "venv",
];

fn build_matcher(patterns: &[String]) -> Option<GlobSet> {
    if patterns.is_empty() {
        return None;
    }
    let mut builder = GlobSetBuilder::new();
    for p in patterns {
        let trimmed = p.trim().trim_end_matches('/');
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        // `*` in gitignore doesn't cross `/`; globset needs literal_separator.
        let glob = GlobBuilder::new(trimmed)
            .literal_separator(true)
            .backslash_escape(false)
            .build()
            .ok()?;
        builder.add(glob);
    }
    builder.build().ok()
}

fn is_skipped(name: &str, matcher: &Option<GlobSet>) -> bool {
    if BUILTIN_SKIP.contains(&name) {
        return true;
    }
    match matcher {
        Some(m) => m.is_match(name),
        None => false,
    }
}

struct PendingEntry {
    path: PathBuf,
    name: String,
    is_dir: bool,
}

#[tauri::command]
pub async fn scan_file_tree(root: String, global_patterns: Vec<String>) -> Result<ScanResult, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err(format!("Not a directory: {root}"));
    }

    // Spawn the walk so the async runtime isn't blocked on a big tree.
    tauri::async_runtime::spawn_blocking(move || scan_blocking(root_path, global_patterns))
        .await
        .map_err(|e| format!("scan task failed: {e}"))?
}

fn scan_blocking(root: PathBuf, global_patterns: Vec<String>) -> Result<ScanResult, String> {
    // Compile the user's global patterns once (gitignore syntax, anchored
    // at the scan root). Project .gitignore files are handled by the walker.
    let mut gb = GitignoreBuilder::new(&root);
    for p in &global_patterns {
        let _ = gb.add_line(None, p);
    }
    let global = gb.build().map_err(|e| format!("invalid global patterns: {e}"))?;

    let name_matcher = build_matcher(&global_patterns);

    let entries: Mutex<Vec<PendingEntry>> = Mutex::new(Vec::new());
    let root_for_walk = root.clone();

    let walker = WalkBuilder::new(&root)
        .hidden(false) // dot-dirs other than the skip list are user content
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .parents(true)
        .require_git(false)
        .follow_links(false)
        .sort_by_file_name(|a, b| a.cmp(b))
        .threads(0) // auto: one thread per core
        .build_parallel();

    walker.run(|| {
        let entries = &entries;
        let global = &global;
        let name_matcher = &name_matcher;
        let root_for_walk = &root_for_walk;
        Box::new(move |entry| {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => return WalkState::Continue,
            };
            let path = entry.path();
            if path == root_for_walk.as_path() {
                return WalkState::Continue;
            }
            let name = match entry.file_name().to_str() {
                Some(n) => n.to_string(),
                None => return WalkState::Continue,
            };
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);

            if is_skipped(&name, name_matcher) {
                return if is_dir {
                    WalkState::Skip
                } else {
                    WalkState::Continue
                };
            }

            // Global patterns are root-anchored gitignore rules.
            let rel = path.strip_prefix(root_for_walk.as_path()).unwrap_or(path);
            let matched = global.matched(rel, is_dir);
            if matched.is_ignore() {
                return if is_dir {
                    WalkState::Skip
                } else {
                    WalkState::Continue
                };
            }

            if let Ok(mut guard) = entries.lock() {
                guard.push(PendingEntry {
                    path: path.to_path_buf(),
                    name,
                    is_dir,
                });
            }
            WalkState::Continue
        })
    });

    let mut pending = entries.into_inner().unwrap_or_default();

    // Deterministic order: by path. Depth-first assembly then naturally
    // yields sorted siblings (dirs already sorted by the walker too).
    pending.sort_by(|a, b| a.path.cmp(&b.path));

    // Assemble the tree bottom-up in O(N): process deepest-first, attaching
    // each node to its parent (created lazily), no per-level array copies.
    let mut files: Vec<FileEntry> = Vec::new();
    let mut children_of: HashMap<PathBuf, Vec<TreeNode>> = HashMap::new();
    let mut dir_labels: HashMap<PathBuf, String> = HashMap::new();

    for entry in pending {
        let label = entry.name.clone();
        if entry.is_dir {
            dir_labels.insert(entry.path.clone(), label);
            continue;
        }
        files.push(FileEntry {
            label: label.clone(),
            value: path_to_string(&entry.path),
        });
        if let Some(parent) = entry.path.parent() {
            children_of
                .entry(parent.to_path_buf())
                .or_default()
                .push(TreeNode {
                    value: path_to_string(&entry.path),
                    label,
                    children: None,
                });
        }
    }

    // Attach directory children deepest-first so a parent's subtree is
    // complete before the parent itself is attached upward.
    let mut dirs: Vec<PathBuf> = dir_labels.keys().cloned().collect();
    dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));

    for dir in dirs {
        let kids = match children_of.remove(&dir) {
            Some(k) if !k.is_empty() => k,
            _ => continue, // empty dirs (or fully ignored) are omitted, as before
        };
        let label = dir_labels.get(&dir).cloned().unwrap_or_default();
        let node = TreeNode {
            value: path_to_string(&dir),
            label,
            children: Some(kids),
        };
        if let Some(parent) = dir.parent() {
            // Files directly in this dir were pushed when their parent key
            // was created; dir nodes attach the same way.
            children_of.entry(parent.to_path_buf()).or_default().push(node);
        }
    }

    let mut tree = children_of.remove(&root).unwrap_or_default();
    sort_nodes(&mut tree);
    files.sort_by(|a, b| a.value.cmp(&b.value));

    Ok(ScanResult { tree, files })
}

fn sort_nodes(nodes: &mut [TreeNode]) {
    nodes.sort_by(|a, b| {
        let a_dir = a.children.is_some();
        let b_dir = b.children.is_some();
        b_dir.cmp(&a_dir).then_with(|| a.label.to_lowercase().cmp(&b.label.to_lowercase()))
    });
    for n in nodes.iter_mut() {
        if let Some(kids) = &mut n.children {
            sort_nodes(kids);
        }
    }
}

fn path_to_string(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::Instant;

    #[test]
    #[ignore]
    fn bench_project_fun() {
        let root = PathBuf::from(r"C:\Users\LDM\Desktop\Project Fun");
        if !root.is_dir() {
            eprintln!("skipping: {root:?} not found");
            return;
        }
        let t0 = Instant::now();
        let result = scan_blocking(root, vec![]).unwrap();
        let dt = t0.elapsed();
        let n_files = result.files.len();
        fn count_nodes(nodes: &[TreeNode]) -> usize {
            nodes.iter().map(|n| 1 + n.children.as_ref().map(|kids| count_nodes(kids)).unwrap_or(0)).sum()
        }
        eprintln!(
            "scan_file_tree: {} files, {} tree nodes in {:?}",
            n_files,
            count_nodes(&result.tree),
            dt
        );
        assert!(n_files > 0);
    }

    #[test]
    fn scans_and_prunes_ignored_dirs() {
        let dir = std::env::temp_dir().join(format!("fc-scan-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src/sub")).unwrap();
        fs::create_dir_all(dir.join("Library")).unwrap();
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        fs::write(dir.join(".gitignore"), "Library/\n*.log\n").unwrap();
        fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
        fs::write(dir.join("src/sub/deep.txt"), "x").unwrap();
        fs::write(dir.join("src/debug.log"), "noise").unwrap();
        fs::write(dir.join("Library/cache.bin"), "noise").unwrap();
        fs::write(dir.join("node_modules/pkg/index.js"), "noise").unwrap();

        let result = scan_blocking(dir.clone(), vec![]).unwrap();

        let paths: Vec<&str> = result.files.iter().map(|f| f.value.as_str()).collect();
        assert!(paths.iter().any(|p| p.ends_with("main.rs")), "{paths:?}");
        assert!(paths.iter().any(|p| p.ends_with("deep.txt")), "{paths:?}");
        assert!(!paths.iter().any(|p| p.contains("Library")), "{paths:?}");
        assert!(!paths.iter().any(|p| p.contains("debug.log")), "{paths:?}");
        assert!(!paths.iter().any(|p| p.contains("node_modules")), "{paths:?}");

        // tree: .gitignore file + "src" dir node (sorted: dirs first)
        assert_eq!(result.tree.len(), 2, "{:#?}", result.tree.iter().map(|n| &n.label).collect::<Vec<_>>());
        let src = result.tree.iter().find(|n| n.label == "src").expect("src node");
        assert!(src.children.is_some());

        let _ = fs::remove_dir_all(&dir);
    }
}
