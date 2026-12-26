import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { loadFolderIndex, saveFolderIndex } from './cache.js';
import { scanFolder } from './folderScanner.js';

const CHANGE_DELAY_MS = 400;
const MAX_WATCHED_SUBFOLDERS = 100;
// Sent again and again while a file is written; another event follows at the end.
const IGNORED_EVENTS = [
    Gio.FileMonitorEvent.CHANGED, Gio.FileMonitorEvent.ATTRIBUTE_CHANGED,
];

const isSameList = (first, second) => first?.length === second.length &&
    second.every((item, index) => item === first[index]);

/**
 * Keeps a list of the images in a folder up to date.
 *
 * `files` holds relative paths, or null until they are known. `missing` tells
 * whether the folder exists. `onChange` is called when either was updated.
 */
export class ImageFolder {
    constructor(path, onChange) {
        this.path = GLib.canonicalize_filename(path, null);
        this.files = null;
        this.missing = false;
        this._onChange = onChange;
        this._cancellable = new Gio.Cancellable();
        this._monitors = new Map();
        this._changeId = 0;
        this._updating = false;
        this._changedWhileUpdating = false;
        this._update().catch(logError);
    }

    destroy() {
        this._cancellable.cancel();
        if (this._changeId)
            GLib.Source.remove(this._changeId);
        this._changeId = 0;
        this._watch([]);
    }

    async _update() {
        this._updating = true;
        if (!this.files) {
            // Start with the saved list; scanning may take a while.
            const saved = await loadFolderIndex(this.path, this._cancellable);
            if (saved?.length > 0 &&
                GLib.file_test(this.path, GLib.FileTest.IS_DIR))
                this._setFiles(saved);
        }

        const result = await scanFolder(this.path, this._cancellable)
            .catch(() => null);
        if (this._cancellable.is_cancelled())
            return;
        this._updating = false;
        if (this._changedWhileUpdating) {
            this._changedWhileUpdating = false;
            this._queueUpdate();
        }

        if (result) {
            this._watch([
                this.path,
                ...result.subfolders.slice(0, MAX_WATCHED_SUBFOLDERS)
                    .map(name => `${this.path}/${name}`),
            ]);
            const isSaved = isSameList(this.files, result.files);
            this._setFiles(result.files);
            if (!isSaved)
                await saveFolderIndex(this.path, result.files);
        } else {
            // Watch the parent, to notice when the folder appears.
            this._watch([GLib.path_get_dirname(this.path)]);
            this._setFiles([], true);
        }
    }

    _setFiles(files, missing = false) {
        if (this._cancellable.is_cancelled())
            return;
        this.files = files;
        this.missing = missing;
        this._onChange();
    }

    // Combine bursts of file changes into one update.
    _queueUpdate() {
        if (this._updating) {
            this._changedWhileUpdating = true;
            return;
        }
        if (this._changeId)
            return;
        this._changeId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, CHANGE_DELAY_MS, () => {
                this._changeId = 0;
                this._update().catch(logError);
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _watch(paths) {
        for (const [path, { monitor, changedId }] of this._monitors) {
            if (!paths.includes(path)) {
                monitor.disconnect(changedId);
                monitor.cancel();
                this._monitors.delete(path);
            }
        }
        for (const path of paths) {
            if (this._monitors.has(path))
                continue;
            try {
                const monitor = Gio.File.new_for_path(path)
                    .monitor_directory(Gio.FileMonitorFlags.NONE, null);
                const changedId = monitor.connect('changed', (_monitor, _file, _other, event) => {
                    if (!IGNORED_EVENTS.includes(event))
                        this._queueUpdate();
                });
                this._monitors.set(path, { monitor, changedId });
            } catch (error) {
                console.warn(`Unable to watch ${path}: ${error}`);
            }
        }
    }
}
