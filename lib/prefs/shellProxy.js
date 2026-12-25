// Talks to the extension running in GNOME Shell.
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { PREFS_INTERFACE, PREFS_PATH } from '../prefsInterface.js';

const ShellProxy = Gio.DBusProxy.makeProxyWrapper(PREFS_INTERFACE);

/** Without an owner of its name, or with the extension off, calls fail. */
export function createShellProxy(cancellable) {
    return new ShellProxy(
        Gio.DBus.session, 'org.gnome.Shell', PREFS_PATH, () => {}, cancellable,
        Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES
    );
}

/** Identifies a window of the preferences to the extension. */
export function getWindowId(window) {
    return [new Gio.Credentials().get_unix_pid(), window.title];
}

/** Monitors in the pixels that frames are placed in. */
export async function getMonitors(proxy) {
    try {
        const [monitors] = await proxy.GetMonitorsAsync();
        if (monitors.length > 0) {
            return monitors.map(
                ([x, y, width, height]) => ({ x, y, width, height })
            );
        }
    } catch (error) {
        if (!(error instanceof GLib.Error))
            throw error;
    }
    return [...Gdk.Display.get_default().get_monitors()].map(({ geometry }) => ({
        x: geometry.x,
        y: geometry.y,
        width: geometry.width,
        height: geometry.height,
    }));
}
