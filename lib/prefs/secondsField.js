// A number field for seconds that can't leave its limits.
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { ignoreWheel, onClickOutside } from './widgets.js';

/**
 * @param {number[]} limits - lowest and highest value
 * @param {Function} onChanged - called with valid seconds, also while typing
 */
export function createSecondsField([min, max], onChanged) {
    const field = new Gtk.SpinButton({
        adjustment: new Gtk.Adjustment({
            lower: min, upper: max, step_increment: 5, page_increment: 60,
        }),
        numeric: true,
        width_chars: String(max).length,
        max_width_chars: String(max).length,
        valign: Gtk.Align.CENTER,
        tooltip_text: _('%d to %d seconds').format(min, max),
    });
    ignoreWheel(field);
    const text = field.get_delegate();
    text.max_length = String(max).length;
    // `numeric` still allows a minus sign.
    text.connect('insert-text', (_text, inserted) => {
        if (/[^0-9]/.test(inserted))
            GObject.signal_stop_emission_by_name(text, 'insert-text');
    });

    field.connect('changed', () => {
        // Too low can be the start of a longer number, so that waits: leaving
        // the field raises it to the minimum.
        const seconds = Number.parseInt(field.text, 10);
        if (seconds >= min)
            onChanged(Math.min(max, seconds));
        // The text can't be replaced while it is changing.
        if (seconds > max) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                field.update();
                return GLib.SOURCE_REMOVE;
            });
        }
    });
    const finish = () => {
        field.update();
        field.get_root()?.set_focus(null);
    };
    text.connect('activate', finish);
    onClickOutside(field, () => {
        if (field.get_focus_child())
            finish();
    });

    return {
        widget: field,
        setSeconds(seconds) {
            // Leaves the text alone while typing.
            const shown = Number(field.text);
            if (shown !== seconds && !(shown > max))
                field.value = seconds;
        },
    };
}
