import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { PREFS_INTERFACE, PREFS_PATH } from './prefsInterface.js';

const PREFS_NAME = 'org.gnome.Shell.Extensions';

/**
 * What the preferences can't do on their own: see the pointer outside of their
 * window, know the monitors in desktop pixels and start editing frames on the
 * desktop. Other apps are refused.
 */
export class PrefsService {
    /** @param {Function} startEditing - called with the window and a frame's id */
    constructor(startEditing) {
        this._startEditing = startEditing;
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
        this._object = Gio.DBusExportedObject.wrapJSObject(PREFS_INTERFACE, this);
        this._object.export(Gio.DBus.session, PREFS_PATH);
    }

    destroy() {
        this._object.unexport();
        Gio.bus_unwatch_name(this._watchId);
    }

    GetMonitorsAsync(_parameters, invocation) {
        const monitors = Main.layoutManager.monitors.map(
            ({ x, y, width, height }) => [x, y, width, height]
        );
        invocation.return_value(new GLib.Variant('(a(iiii))', [monitors]));
    }

    StartEditingAsync([pid, title, frameId], invocation) {
        const window = this._findWindow(pid, title, invocation);
        if (!window)
            return;
        this._startEditing(window, frameId);
        invocation.return_value(null);
    }

    GetPointerAsync([pid, title], invocation) {
        const window = this._findWindow(pid, title, invocation);
        if (!window)
            return;
        const [x, y] = global.get_pointer();
        const frame = window.get_frame_rect();
        invocation.return_value(new GLib.Variant('(dd)', [x - frame.x, y - frame.y]));
    }

    _findWindow(pid, title, invocation) {
        const window = invocation.get_sender() === this._prefsOwner &&
            global.get_window_actors()
                .map(actor => actor.meta_window)
                .find(other => other.get_pid() === pid && other.get_title() === title);
        if (!window) {
            invocation.return_error_literal(
                Gio.DBusError, Gio.DBusError.ACCESS_DENIED, 'Not a preferences window'
            );
        }
        return window;
    }
}
