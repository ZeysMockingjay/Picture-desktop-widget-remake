// Recursive, non-blocking search for pictures and videos.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { isMedia } from './mediaTypes.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');

const MAX_DEPTH = 6;
const MAX_FILES = 20000;
const MAX_FOLDERS = 20000;
const BATCH_SIZE = 200;

/** Call `onInfo` for every entry of a folder, until it returns false. */
export async function forEachEntry(folder, attributes, cancellable, onInfo) {
    const enumerator = await folder.enumerate_children_async(
        attributes, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable
    );
    try {
        let infos;
        do {
            // eslint-disable-next-line no-await-in-loop
            infos = await enumerator.next_files_async(
                BATCH_SIZE, GLib.PRIORITY_LOW, cancellable
            );
            for (const info of infos) {
                if (onInfo(info) === false)
                    return;
            }
        } while (infos.length > 0);
    } finally {
        enumerator.close_async(GLib.PRIORITY_LOW, null).catch(() => {});
    }
}

/**
 * Find images below a folder. Unreadable subfolders are skipped; an unreadable
 * top folder throws.
 *
 * @param {string} path - folder to search
 * @param {Gio.Cancellable} cancellable
 * @param {boolean} firstFolderOnly - stop after the first folder with images
 * @returns {{files: string[], subfolders: string[]}} sorted relative paths
 */
export async function scanFolder(path, cancellable, firstFolderOnly = false) {
    const files = [];
    const subfolders = [];
    const queue = [{ prefix: '', depth: 1 }];

    // Breadth first: subfolders are added to the queue while it is walked.
    for (const { prefix, depth } of queue) {
        try {
            // eslint-disable-next-line no-await-in-loop
            await forEachEntry(
                Gio.File.new_for_path(`${path}/${prefix}`),
                'standard::name,standard::type',
                cancellable,
                info => {
                    const name = info.get_name();
                    if (name.startsWith('.'))
                        return true;
                    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                        if (depth < MAX_DEPTH && queue.length < MAX_FOLDERS) {
                            subfolders.push(prefix + name);
                            queue.push({ prefix: `${prefix}${name}/`, depth: depth + 1 });
                        }
                    } else if (isMedia(name)) {
                        files.push(prefix + name);
                    }
                    return files.length < MAX_FILES;
                }
            );
        } catch (error) {
            if (!prefix || cancellable.is_cancelled())
                throw error;
        }
        if (files.length >= MAX_FILES || (firstFolderOnly && files.length > 0))
            break;
    }
    return { files: files.sort(), subfolders };
}

/** Path of the first picture below a folder that isn't left out, or null. */
export async function findFirstPicture({ imagePath, excluded }, cancellable) {
    const leftOut = new Set(excluded);
    // Looking through everything is rarely necessary.
    for (const firstFolderOnly of [true, false]) {
        // eslint-disable-next-line no-await-in-loop
        const { files } = await scanFolder(imagePath, cancellable, firstFolderOnly);
        const name = files.find(file => !leftOut.has(file));
        if (name)
            return `${imagePath}/${name}`;
    }
    return null;
}
