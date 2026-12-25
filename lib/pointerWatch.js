import GLib from 'gi://GLib';

const INTERVAL_MS = 33;
const IDLE_MS = 1000;

/** Reports pointer movement, without using power while the user is away. */
export class PointerWatch {
    constructor(onMoved) {
        this._onMoved = onMoved;
        this._x = null;
        this._y = null;
        this._timerId = 0;
        this._activeWatchId = 0;
        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._idleWatchId = this._idleMonitor.add_idle_watch(
            IDLE_MS, () => this._pause()
        );
        this._start();
    }

    destroy() {
        this._stop();
        this._idleMonitor.remove_watch(this._idleWatchId);
        if (this._activeWatchId)
            this._idleMonitor.remove_watch(this._activeWatchId);
        this._activeWatchId = 0;
    }

    _start() {
        this._stop();
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, INTERVAL_MS, () => {
            const [x, y] = global.get_pointer();
            if (x !== this._x || y !== this._y) {
                this._x = x;
                this._y = y;
                this._onMoved(x, y);
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stop() {
        if (this._timerId)
            GLib.Source.remove(this._timerId);
        this._timerId = 0;
    }

    _pause() {
        this._stop();
        // Called once, at the next input.
        this._activeWatchId ||= this._idleMonitor.add_user_active_watch(() => {
            this._activeWatchId = 0;
            this._start();
        });
    }
}
