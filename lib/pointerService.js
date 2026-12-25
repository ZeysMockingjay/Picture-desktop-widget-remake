import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { POINTER_INTERFACE, POINTER_PATH } from './pointerInterface.js';

const PREFS_NAME = 'org.gnome.Shell.Extensions';

/**
 * Tells the preferences where the pointer is relative to one of its windows.
 * Wayland apps only see the pointer above their own windows, so other apps are
 * refused.
 */
export class PointerService {
    constructor() {
        this._prefsOwner = null;
        this._watchId = Gio.bus_watch_name(
            Gio.BusType.SESSION, PREFS_NAME, Gio.BusNameWatcherFlags.NONE,
            (_connection, _name, owner) => {
                this._prefsOwner = owner;
            },
            () => {
                this._prefsOwner = null;
            }
        );
        this._object = Gio.DBusExportedObject.wrapJSObject(POINTER_INTERFACE, this);
        this._object.export(Gio.DBus.session, POINTER_PATH);
    }

    destroy() {
        this._object.unexport();
        Gio.bus_unwatch_name(this._watchId);
    }

    GetPointerAsync([pid, title], invocation) {
        const window = invocation.get_sender() === this._prefsOwner &&
            global.get_window_actors()
                .map(actor => actor.meta_window)
                .find(other => other.get_pid() === pid && other.get_title() === title);
        if (!window) {
            invocation.return_error_literal(
                Gio.DBusError, Gio.DBusError.ACCESS_DENIED, 'Not a preferences window'
            );
            return;
        }
        const [x, y] = global.get_pointer();
        const frame = window.get_frame_rect();
        invocation.return_value(new GLib.Variant('(dd)', [x - frame.x, y - frame.y]));
    }
}
