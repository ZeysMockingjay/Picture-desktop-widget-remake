// Files kept in the user's cache folder: folder indexes and frame-sized images.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { forEachEntry } from './folderScanner.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.Subprocess.prototype, 'wait_check_async');

const FILE_PREFIX = 'picture-desktop-widget-remake-';
const IMAGE_PREFIX = `${FILE_PREFIX}rendition-`;
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_IMAGE_BYTES = 256 * 1024 * 1024;
const CLEANUP_DELAY_SECONDS = 15;
const HELPER_TIMEOUT_SECONDS = 30;

function getCacheFile(prefix, key, extension) {
    const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, key, -1);
    return Gio.File.new_for_path(
        `${GLib.get_user_cache_dir()}/${prefix}${hash}.${extension}`
    );
}

const getIndexFile = path => getCacheFile(`${FILE_PREFIX}folder-`, path, 'json');

/** File list saved by the last scan of a folder, or null. */
export async function loadFolderIndex(path, cancellable) {
    try {
        const [contents] = await getIndexFile(path).load_contents_async(cancellable);
        const index = JSON.parse(new TextDecoder().decode(contents));
        return index.version === 1 && index.folderPath === path
            ? index.fileNames
            : null;
    } catch {
        return null;
    }
}

export async function saveFolderIndex(path, fileNames) {
    const json = JSON.stringify({ version: 1, folderPath: path, fileNames });
    try {
        await getIndexFile(path).replace_contents_bytes_async(
            new GLib.Bytes(new TextEncoder().encode(json)),
            null, false, Gio.FileCreateFlags.NONE, null
        );
    } catch (error) {
        console.warn(`Unable to save image folder index: ${error}`);
    }
}

/** Provides copies of images scaled down to the size of a frame. */
export class ImageCache {
    /**
     * @param {string} helperPath - path of scaleImage.js
     * @param {number} parallel - images to prepare at the same time
     */
    constructor(helperPath, parallel = 1) {
        this._helperPath = helperPath;
        this._cancellable = new Gio.Cancellable();
        this._queues = Array.from({ length: parallel }, () => Promise.resolve());
        this._nextQueue = 0;
        this._cleanupId = 0;
        this._helperTimeouts = new Set();
        this._scheduleCleanup();
    }

    destroy() {
        this._cancellable.cancel();
        if (this._cleanupId)
            GLib.Source.remove(this._cleanupId);
        this._cleanupId = 0;
        this._helperTimeouts.forEach(id => GLib.Source.remove(id));
        this._helperTimeouts.clear();
    }

    /** Path of a PNG cropped to width x height pixels; created when missing. */
    async getImage(path, width, height, cancellable) {
        const info = await Gio.File.new_for_path(path).query_info_async(
            'standard::size,time::modified,time::modified-usec',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable
        );
        const file = getCacheFile(IMAGE_PREFIX, [
            path,
            info.get_size(),
            info.get_attribute_uint64('time::modified'),
            info.get_attribute_uint32('time::modified-usec'),
            'exact-v5',
            `${width}x${height}`,
        ].join('|'), 'png');

        if (!this._markUsed(file)) {
            // Only a few at a time, to keep the load on the computer low.
            const index = this._nextQueue++ % this._queues.length;
            const job = this._queues[index].then(
                () => this._createImage(path, file.get_path(), width, height, cancellable)
            );
            this._queues[index] = job.catch(() => {});
            await job;
        }
        return file.get_path();
    }

    // Cleanup removes the least recently used files first. False if missing.
    _markUsed(file) {
        try {
            return file.set_attribute_uint64(
                'time::modified', Math.floor(Date.now() / 1000),
                Gio.FileQueryInfoFlags.NONE, null
            );
        } catch {
            return false;
        }
    }

    // Decoding blocks, so it happens in a separate process.
    async _createImage(path, target, width, height, cancellable) {
        cancellable.set_error_if_cancelled();
        const process = Gio.Subprocess.new(
            ['gjs', '-m', this._helperPath, path, target, `${width}`, `${height}`],
            Gio.SubprocessFlags.NONE
        );
        // Don't let one image that never finishes hold up all others.
        const timeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, HELPER_TIMEOUT_SECONDS, () => {
                this._helperTimeouts.delete(timeoutId);
                process.force_exit();
                return GLib.SOURCE_REMOVE;
            }
        );
        this._helperTimeouts.add(timeoutId);
        try {
            await process.wait_check_async(cancellable);
        } catch (error) {
            process.force_exit();
            throw error;
        } finally {
            if (this._helperTimeouts.delete(timeoutId))
                GLib.Source.remove(timeoutId);
        }
        this._scheduleCleanup();
    }

    _scheduleCleanup() {
        if (this._cleanupId || this._cancellable.is_cancelled())
            return;
        this._cleanupId = GLib.timeout_add_seconds(
            GLib.PRIORITY_LOW, CLEANUP_DELAY_SECONDS, () => {
                this._cleanupId = 0;
                this._cleanUp().catch(error => {
                    if (!this._cancellable.is_cancelled())
                        console.warn(`Unable to clean up image cache: ${error}`);
                });
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    async _cleanUp() {
        const folder = Gio.File.new_for_path(GLib.get_user_cache_dir());
        const entries = [];
        await forEachEntry(
            folder,
            'standard::name,standard::type,standard::size,time::modified',
            this._cancellable,
            info => {
                const name = info.get_name();
                if (name.startsWith(FILE_PREFIX) &&
                    info.get_file_type() === Gio.FileType.REGULAR) {
                    entries.push({
                        name,
                        size: name.startsWith(IMAGE_PREFIX) ? info.get_size() : 0,
                        modified: info.get_attribute_uint64('time::modified'),
                    });
                }
            }
        );

        const oldest = Date.now() / 1000 - MAX_AGE_SECONDS;
        let total = 0;
        entries.sort((a, b) => b.modified - a.modified);
        for (const { name, size, modified } of entries) {
            total += size;
            if (modified >= oldest && total <= MAX_IMAGE_BYTES)
                continue;
            total -= size;
            folder.get_child(name)
                .delete_async(GLib.PRIORITY_LOW, null)
                .catch(error => console.warn(`Unable to remove ${name}: ${error}`));
        }
    }
}
