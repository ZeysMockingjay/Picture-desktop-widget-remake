// Lets the light on the glowing icons follow the pointer.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { createShellProxy, getWindowId } from './shellProxy.js';

const MOVING_INTERVAL_MS = 33;
// While the pointer stays where it is, or inside the window.
const RESTING_INTERVAL_MS = 150;
const RESTING_AFTER_MS = 1000;

/** Call `onMoved` with the pointer position relative to a window until it closes. */
function followPointer(window, onMoved, onLeft) {
    const motion = new Gtk.EventControllerMotion();
    motion.connect('motion', (_controller, x, y) => onMoved(x, y));
    motion.connect('leave', onLeft);
    window.add_controller(motion);

    // Only the extension knows about the pointer outside of the window.
    const cancellable = new Gio.Cancellable();
    const proxy = createShellProxy(cancellable);
    let timerId = 0;
    let last = [];
    let movedAt = 0;
    const askLater = () => {
        const isResting =
            GLib.get_monotonic_time() - movedAt > RESTING_AFTER_MS * 1000;
        timerId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, isResting ? RESTING_INTERVAL_MS : MOVING_INTERVAL_MS,
            () => {
                timerId = 0;
                ask();
                return GLib.SOURCE_REMOVE;
            }
        );
    };
    const ask = () => {
        if (motion.contains_pointer || window.suspended || !proxy.g_name_owner) {
            askLater();
            return;
        }
        proxy.GetPointerRemote(...getWindowId(window), (position, error) => {
            if (cancellable.is_cancelled())
                return;
            if (!error && (position[0] !== last[0] || position[1] !== last[1])) {
                last = position;
                movedAt = GLib.get_monotonic_time();
                onMoved(...position);
            }
            askLater();
        });
    };
    askLater();
    window.connect('close-request', () => {
        cancellable.cancel();
        if (timerId)
            GLib.Source.remove(timerId);
        timerId = 0;
        return false;
    });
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
            // Small icons spread the light's way over the whole window.
            const rangeX = icon.lightRange ??
                Math.max(centerX, window.get_width() - centerX);
            const rangeY = icon.lightRange ??
                Math.max(centerY, window.get_height() - centerY);
            icon.setLight((x - centerX) / rangeX, (y - centerY) / rangeY);
            icon.setDistance?.(Math.hypot(x - centerX, y - centerY));
        }
    }, () => icons.forEach(icon => icon.setDistance?.(Infinity)));
}
