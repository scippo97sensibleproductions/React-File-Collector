import {createFileRoute} from '@tanstack/react-router';
import {useCallback, useEffect, useRef, useState} from 'react';
import {BaseDirectory, exists} from '@tauri-apps/plugin-fs';
import {invoke} from '@tauri-apps/api/core';
import {open as openDialog} from '@tauri-apps/plugin-dialog';
import {useDebouncedValue} from '@mantine/hooks';
import {notifications} from '@mantine/notifications';
import {FileManager} from '../components/FileManager.tsx';
import type {GitIgnoreItem} from '../models/GitIgnoreItem.ts';
import {DefinedTreeNode} from '../models/tree.ts';
import {
    loadLastActivePath,
    loadSelectionsForPath,
    saveLastActivePath,
    saveSelectionsForPath
} from '../helpers/SessionManager.ts';

const GITIGNORE_PATH = import.meta.env.VITE_GITIGNORE_PATH ?? 'FileCollector/gitignores.json';
const parsedBaseDir = parseInt(import.meta.env.VITE_FILE_BASE_PATH ?? '', 10);
const BASE_DIR = (Number.isNaN(parsedBaseDir) ? 21 : parsedBaseDir) as BaseDirectory;

interface ScanResult {
    tree: DefinedTreeNode[];
    files: { label: string; value: string }[];
}

async function fetchGitIgnoreItems(): Promise<GitIgnoreItem[]> {
    try {
        const {readTextFile, exists} = await import('@tauri-apps/plugin-fs');
        const fileExists = await exists(GITIGNORE_PATH, {baseDir: BASE_DIR});
        if (fileExists) {
            const content = await readTextFile(GITIGNORE_PATH, {baseDir: BASE_DIR});
            const items = JSON.parse(content);
            return Array.isArray(items) ? items : [];
        }
    } catch {
        return [];
    }
    return [];
}

const IndexComponent = () => {
    const [path, setPath] = useState<string | null>(null);
    const [treeData, setTreeData] = useState<DefinedTreeNode[]>([]);
    const [allFiles, setAllFiles] = useState<{ label: string; value: string }[]>([]);
    const [checkedItems, setCheckedItems] = useState<string[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [debouncedCheckedItems] = useDebouncedValue(checkedItems, 1000);

    const abortControllerRef = useRef<AbortController | null>(null);

    const buildFileTree = useCallback(async (
        rootPath: string,
        gitIgnoreItems: GitIgnoreItem[],
        signal: AbortSignal
    ): Promise<ScanResult> => {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

        // Single native scan: parallel walk in Rust honoring .gitignore,
        // the global pattern list, and a built-in noise skip list.
        const globalPatterns = gitIgnoreItems.map(i => i.pattern).filter(p => typeof p === 'string' && p.trim().length > 0);
        return invoke<ScanResult>('scan_file_tree', {
            root: rootPath,
            globalPatterns,
        });
    }, []);

    const handleAbort = useCallback(() => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
            abortControllerRef.current = null;
        }
        setIsLoading(false);
        notifications.show({
            title: 'Cancelled',
            message: 'Folder loading was aborted by user.',
            color: 'yellow'
        });
    }, []);

    const loadDirectory = useCallback(async (selectedPath: string) => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }
        const controller = new AbortController();
        abortControllerRef.current = controller;

        setIsLoading(true);
        setPath(selectedPath);
        setTreeData([]);
        setAllFiles([]);
        setCheckedItems([]);

        try {
            const gitIgnoreItems = await fetchGitIgnoreItems();
            if (controller.signal.aborted) return;

            const {tree, files: allFiles} = await buildFileTree(selectedPath, gitIgnoreItems, controller.signal);

            if (controller.signal.aborted) return;

            setTreeData(tree);
            setAllFiles(allFiles);

            const sessionPaths = await loadSelectionsForPath(selectedPath);
            if (sessionPaths.length > 0) {
                const allFilePaths = new Set(allFiles.map(f => f.value));
                const validSessionPaths = sessionPaths.filter(p => allFilePaths.has(p));
                setCheckedItems(validSessionPaths);
            }

        } catch (e) {
            if (e instanceof DOMException && e.name === 'AbortError') {
                return;
            }
            console.error('Failed to build file tree:', e);
        } finally {
            if (abortControllerRef.current === controller) {
                setIsLoading(false);
                abortControllerRef.current = null;
            }
        }
    }, [buildFileTree]);

    useEffect(() => {
        const restoreLastSession = async () => {
            const lastPath = await loadLastActivePath();
            if (lastPath && await exists(lastPath)) {
                await loadDirectory(lastPath);
            } else {
                setIsLoading(false);
            }
        };

        restoreLastSession();

        return () => {
            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
            }
        };
    }, [loadDirectory]);

    useEffect(() => {
        saveLastActivePath(path);
    }, [path]);

    useEffect(() => {
        if (path && !isLoading) {
            saveSelectionsForPath(path, debouncedCheckedItems);
        }
    }, [debouncedCheckedItems, path, isLoading]);

    const handleSelectFolder = async () => {
        const selected = await openDialog({directory: true, multiple: false});
        if (typeof selected === 'string') {
            await loadDirectory(selected);
        }
    };

    const handleReloadTree = () => {
        if (path) {
            loadDirectory(path);
        }
    };

    const handleNodeToggle = (node: DefinedTreeNode) => {
        const collectFilePaths = (n: DefinedTreeNode): string[] => {
            if (!n.children) return [n.value];
            return n.children.flatMap(collectFilePaths);
        };
        const pathsToToggle = new Set(collectFilePaths(node));
        const currentCheckedSet = new Set(checkedItems);

        const allPathsPresent = Array.from(pathsToToggle).every(p => currentCheckedSet.has(p));

        if (allPathsPresent) {
            setCheckedItems(current => current.filter(p => !pathsToToggle.has(p)));
        } else {
            setCheckedItems(current => [...new Set([...current, ...Array.from(pathsToToggle)])]);
        }
    };

    return (
        <FileManager
            allFiles={allFiles}
            checkedItems={checkedItems}
            data={treeData}
            isLoading={isLoading}
            path={path}
            setCheckedItems={setCheckedItems}
            onAbort={handleAbort}
            onNodeToggle={handleNodeToggle}
            onReloadTree={handleReloadTree}
            onSelectFolder={handleSelectFolder}
        />
    );
};

export const Route = createFileRoute('/')({
    component: IndexComponent,
});