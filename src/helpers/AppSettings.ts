// Persisted app settings (localStorage + optional env override).
// File sizes use decimal units (1 KB = 1000 bytes) to match the
// long-standing 200_000-byte default limit.

export const DEFAULT_MAX_FILE_SIZE_KB = 200;
export const MIN_MAX_FILE_SIZE_KB = 1;
export const MAX_MAX_FILE_SIZE_KB = 100_000;

const MAX_FILE_SIZE_STORAGE_KEY = 'file-collector-max-file-size-kb';
export const MAX_FILE_SIZE_CHANGED_EVENT = 'file-collector:max-file-size-changed';

/** Returns the value if it is a valid limit (whole KB within bounds), else null. */
export function parseMaxFileSizeKb(value: unknown): number | null {
    let parsed: number;
    if (typeof value === 'number') {
        parsed = value;
    } else if (typeof value === 'string') {
        parsed = Number(value.trim());
    } else {
        return null;
    }

    if (!Number.isFinite(parsed) || parsed <= 0) {
        return null;
    }

    const rounded = Math.round(parsed);
    if (rounded < MIN_MAX_FILE_SIZE_KB || rounded > MAX_MAX_FILE_SIZE_KB) {
        return null;
    }

    return rounded;
}

function readEnvMaxFileSizeKb(): number | null {
    const raw = import.meta.env.VITE_MAX_FILE_SIZE_KB;
    if (!raw) {
        return null;
    }
    return parseMaxFileSizeKb(raw);
}

/** Stored setting wins, then the env override, then the default. */
export function loadMaxFileSizeKb(): number {
    try {
        const stored = localStorage.getItem(MAX_FILE_SIZE_STORAGE_KEY);
        if (stored) {
            const parsed = parseMaxFileSizeKb(stored);
            if (parsed !== null) {
                return parsed;
            }
        }
    } catch {
        // Storage unavailable; fall through to env/default.
    }

    return readEnvMaxFileSizeKb() ?? DEFAULT_MAX_FILE_SIZE_KB;
}

/** Persists a valid limit and notifies listeners in this window. Returns false if invalid. */
export function saveMaxFileSizeKb(kb: number): boolean {
    const parsed = parseMaxFileSizeKb(kb);
    if (parsed === null) {
        return false;
    }

    try {
        localStorage.setItem(MAX_FILE_SIZE_STORAGE_KEY, String(parsed));
    } catch {
        // Still notify in-memory listeners below.
    }

    window.dispatchEvent(new CustomEvent<number>(MAX_FILE_SIZE_CHANGED_EVENT, {detail: parsed}));
    return true;
}

/** Subscribes to limit changes (same window, or storage changes from other windows). */
export function subscribeMaxFileSizeKb(listener: (kb: number) => void): () => void {
    const handler = (event: Event) => {
        const detail = (event as CustomEvent<unknown>).detail;
        listener(parseMaxFileSizeKb(detail) ?? loadMaxFileSizeKb());
    };
    const storageHandler = (event: StorageEvent) => {
        if (event.key === MAX_FILE_SIZE_STORAGE_KEY) {
            listener(loadMaxFileSizeKb());
        }
    };

    window.addEventListener(MAX_FILE_SIZE_CHANGED_EVENT, handler);
    window.addEventListener('storage', storageHandler);

    return () => {
        window.removeEventListener(MAX_FILE_SIZE_CHANGED_EVENT, handler);
        window.removeEventListener('storage', storageHandler);
    };
}

export function formatFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return `${bytes} B`;
    }
    if (bytes < 1_000) {
        return `${bytes} B`;
    }
    if (bytes < 1_000_000) {
        return `${bytes / 1_000} KB`;
    }
    if (bytes < 1_000_000_000) {
        return `${(bytes / 1_000_000).toFixed(2)} MB`;
    }
    return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}
