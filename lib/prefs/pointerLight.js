// Lets the light on the glowing icons follow the pointer.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { POINTER_INTERFACE, POINTER_PATH } from '../pointerInterface.js';

const POINTER_INTERVAL_MS = 33;
const PointerProxy = Gio.DBusProxy.makeProxyWrapper(POINTER_INTERFACE);

/** Call `onMoved` with the pointer position relative to a window until it closes. */
function followPointer(window, onMoved) {
    // Works everywhere on the screen, but needs the extension to be enabled.
    const pid = new Gio.Credentials().get_unix_pid();
    const cancellable = new Gio.Cancellable();
    const proxy = new PointerProxy(
        Gio.DBus.session, 'org.gnome.Shell', POINTER_PATH, () => {}, cancellable,
        Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES
    );
    let waiting = false;
    const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POINTER_INTERVAL_MS, () => {
        if (!waiting && !window.suspended && proxy.g_name_owner) {
            waiting = true;
            proxy.GetPointerRemote(pid, window.title, (result, error) => {
                waiting = false;
                if (!error && !cancellable.is_cancelled())
                    onMoved(...result);
            });
        }
        return GLib.SOURCE_CONTINUE;
    });
    window.connect('close-request', () => {
        GLib.Source.remove(timerId);
        cancellable.cancel();
        return false;
    });

    const motion = new Gtk.EventControllerMotion();
    motion.connect('motion', (_controller, x, y) => onMoved(x, y));
    window.add_controller(motion);
}

/** Point the light on some icons at the pointer until their window closes. */
export function lightIcons(window, icons) {
    followPointer(window, (x, y) => {
        for (const icon of icons) {
            const [ok, bounds] = icon.compute_bounds(window);
            if (!ok)
                continue;
            const centerX = bounds.get_x() + bounds.get_width() / 2;
            const centerY = bounds.get_y() + bounds.get_height() / 2;
            icon.setLight(
                (x - centerX) / Math.max(centerX, window.get_width() - centerX),
                (y - centerY) / Math.max(centerY, window.get_height() - centerY)
            );
        }
    });
}
