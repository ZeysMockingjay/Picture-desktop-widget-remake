// Plays an animation or video. A separate process decodes it, so that large or
// damaged files can't disturb the shell, and shares its pictures through files in
// memory.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import { getSlotPaths } from './mediaTypes.js';

const MAX_SIZE = 1920;
const COVER_CHECK_SECONDS = 1;
// The first video ever played may take a while, as GStreamer looks for its plugins.
const START_TIMEOUT_SECONDS = 12;
const MAX_STARTS = 3;

function setPixels(content, bytes, width, height) {
    const pixels = [bytes, Cogl.PixelFormat.RGBA_8888_PRE, width, height, width * 4];
    // Until GNOME 47, this came from Clutter and needed no context.
    if (!Clutter.Image) {
        const backend = global.stage.context?.get_backend?.() ??
            Clutter.get_default_backend();
        pixels.unshift(backend.get_cogl_context());
    }
    content.set_bytes(...pixels);
    content.invalidate();
}

// Whether a window hides all of a rectangle.
function isCovered({ x, y, width, height }) {
    const workspace = global.workspace_manager.get_active_workspace();
    return global.get_window_actors().some(({ metaWindow: window }) => {
        // Such as the window of desktop icons.
        if (!window || window.minimized || window.skip_taskbar ||
            !window.located_on_workspace(workspace))
            return false;
        const frame = window.get_frame_rect();
        return frame.x <= x && frame.y <= y &&
            frame.x + frame.width >= x + width && frame.y + frame.height >= y + height;
    });
}

export class MediaPlayer {
    /**
     * @param {string} playerPath - path of playMedia.js
     * @param {string} path - file to play
     * @param {{width: number, height: number}} size - in screen pixels
     * @param {object} options - sound, volume, speed, repeat and pauseCovered
     * @param {Function} getRectangle - where it is on the desktop
     * @param {Function} onStopped - at the end, or when it can't be played
     */
    constructor(playerPath, path, { width, height }, options, getRectangle, onStopped) {
        const scale = Math.min(1, MAX_SIZE / Math.max(width, height));
        this._width = Math.round(width * scale);
        this._height = Math.round(height * scale);
        this._options = { ...options, playing: true, radius: 0 };
        this._getRectangle = getRectangle;
        this._onStopped = onStopped;
        this._process = null;
        this._slots = null;
        this._reading = null;
        this._starts = 0;
        this._startTimeoutId = 0;
        this.hasPlayed = false;

        this._content =
            St.ImageContent.new_with_preferred_size(this._width, this._height);
        this.actor = new Clutter.Actor();
        this._playerPath = playerPath;
        this._path = path;
        // Once the shape is known and the frame is in place.
        this._startId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._startId = 0;
            this._start();
            return GLib.SOURCE_REMOVE;
        });
        this._coverId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, COVER_CHECK_SECONDS, () => {
                this._updatePlaying();
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    destroy() {
        this._stopProcess();
        if (this._startId)
            GLib.Source.remove(this._startId);
        this._startId = 0;
        GLib.Source.remove(this._coverId);
        this.actor.destroy();
    }

    _stopProcess() {
        this._reading?.cancel();
        this._reading = null;
        this._stopStartTimeout();
        if (this._process) {
            this._process.force_exit();
            this._removeFiles();
        }
        this._process = null;
        this._slots = null;
    }

    _removeFiles() {
        getSlotPaths(this._bufferPath).forEach(path => GLib.unlink(path));
    }

    _stopStartTimeout() {
        if (this._startTimeoutId)
            GLib.Source.remove(this._startTimeoutId);
        this._startTimeoutId = 0;
    }

    setShape(width, height, radius) {
        this.actor.set_size(width, height);
        // The pictures may have another resolution than the frame.
        this._send({ radius: radius * this._width / width });
    }

    setOptions(options) {
        this._send(options);
        this._updatePlaying();
    }

    _updatePlaying() {
        const covered = this._options.pauseCovered && this.actor.mapped &&
            isCovered(this._getRectangle());
        this._send({ playing: !covered });
    }

    _send(changes) {
        const isNew = Object.keys(changes)
            .some(key => this._options[key] !== changes[key]);
        Object.assign(this._options, changes);
        if (!isNew || !this._process)
            return;
        const line = new TextEncoder().encode(`${JSON.stringify(this._options)}\n`);
        try {
            // Short enough to fit the pipe, so this doesn't wait.
            this._process.get_stdin_pipe().write_all(line, null);
        } catch {
            // It just stopped.
        }
    }

    _start() {
        this._bufferPath = GLib.build_filenamev([
            GLib.get_user_runtime_dir(),
            `picture-desktop-widget-${GLib.uuid_string_random()}`,
        ]);
        try {
            this._process = Gio.Subprocess.new([
                'gjs', '-m', this._playerPath, this._path, this._bufferPath,
                `${this._width}`, `${this._height}`, JSON.stringify(this._options),
            ], Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (error) {
            console.warn(`Unable to play ${this._path}: ${error}`);
            this._onStopped();
            return;
        }
        // Opening a video rarely hangs, and then works the next time.
        this._starts++;
        this._startTimeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, START_TIMEOUT_SECONDS, () => {
                // Nothing is shown yet while it is paused.
                if (!this._options.playing)
                    return GLib.SOURCE_CONTINUE;
                this._startTimeoutId = 0;
                this._stopProcess();
                if (this._starts < MAX_STARTS)
                    this._start();
                else
                    this._onStopped();
                return GLib.SOURCE_REMOVE;
            }
        );
        this._reading = new Gio.Cancellable();
        this._readNext(this._process.get_stdout_pipe(), this._reading);
    }

    // Every byte is the number of the slot with a new picture.
    _readNext(stream, cancellable) {
        stream.read_bytes_async(16, GLib.PRIORITY_DEFAULT, cancellable, (_stream, result) => {
            let slots = [];
            try {
                slots = stream.read_bytes_finish(result).toArray();
                if (slots.length > 0)
                    this._show(slots.at(-1));
            } catch (error) {
                if (cancellable.is_cancelled())
                    return;
                console.warn(`Unable to play ${this._path}: ${error}`);
                slots = [];
            }
            if (cancellable.is_cancelled())
                return;
            if (slots.length > 0)
                this._readNext(stream, cancellable);
            else
                this._onStopped();
        });
    }

    _show(slot) {
        if (!this._slots) {
            this._slots = getSlotPaths(this._bufferPath)
                .map(path => GLib.MappedFile.new(path, false).get_bytes());
            // They stay available until both sides are done with them.
            this._removeFiles();
        }
        setPixels(this._content, this._slots[slot], this._width, this._height);
        if (!this.hasPlayed) {
            this.hasPlayed = true;
            this._stopStartTimeout();
            this.actor.content = this._content;
        }
    }
}
