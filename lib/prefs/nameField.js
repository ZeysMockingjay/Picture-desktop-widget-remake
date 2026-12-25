// The name of a frame, which turns into a text field when clicked.
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const MIN_CHARS = 10;
const MAX_CHARS = 32;

/** @param {Function} onChanged - called with the new name while typing */
export function createNameField(onChanged) {
    let name = '';
    let original = '';

    const label = new Gtk.Label({
        ellipsize: Pango.EllipsizeMode.END,
        max_width_chars: MAX_CHARS,
        css_classes: ['title-1'],
    });
    const content = new Gtk.Box({ spacing: 10 });
    content.append(label);
    content.append(new Gtk.Image({
        icon_name: 'document-edit-symbolic',
        pixel_size: 16,
    }));
    const button = new Gtk.Button({
        child: content,
        tooltip_text: _('Edit the name'),
        css_classes: ['frame-title-button'],
    });
    const entry = new Gtk.Entry({
        xalign: 0.5,
        placeholder_text: _('Name'),
        css_classes: ['title-1', 'frame-title-entry'],
    });
    entry.update_property([Gtk.AccessibleProperty.LABEL], [_('Name of the frame')]);
    const widget = new Gtk.Stack({ hhomogeneous: false });
    widget.add_child(button);
    widget.add_child(entry);

    const finish = () => {
        if (widget.visible_child === button)
            return;
        widget.visible_child = button;
        // Don't leave an outline around the name.
        if (button.has_focus)
            widget.get_root().set_focus(null);
    };
    button.connect('clicked', () => {
        original = name;
        entry.text = name;
        widget.visible_child = entry;
        // Selects everything, ready to type over.
        entry.grab_focus();
    });
    entry.connect('changed', () => {
        // Grow with the text.
        entry.width_chars =
            Math.min(MAX_CHARS, Math.max(MIN_CHARS, entry.text.length + 1));
        const text = entry.text.trim();
        // An empty name keeps the last one.
        if (widget.visible_child === entry)
            onChanged(text || original);
    });
    entry.connect('activate', finish);

    const keys = new Gtk.EventControllerKey({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
    });
    keys.connect('key-pressed', (_controller, key) => {
        if (key !== Gdk.KEY_Escape)
            return false;
        onChanged(original);
        finish();
        return true;
    });
    entry.add_controller(keys);
    const focus = new Gtk.EventControllerFocus();
    focus.connect('leave', finish);
    entry.add_controller(focus);

    // A click on an empty part of the window finishes, too.
    let clickedWindow = null;
    const click = new Gtk.GestureClick({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
    });
    click.connect('pressed', (_gesture, _count, x, y) => {
        if (widget.visible_child !== entry)
            return;
        const target = clickedWindow.pick(x, y, Gtk.PickFlags.DEFAULT);
        if (!target || (target !== entry && !target.is_ancestor(entry)))
            finish();
    });
    widget.connect('realize', () => {
        if (clickedWindow)
            return;
        clickedWindow = widget.get_root();
        clickedWindow.add_controller(click);
    });

    return {
        widget,
        setName(text) {
            name = text;
            label.label = text || _('Image frame');
        },
    };
}
