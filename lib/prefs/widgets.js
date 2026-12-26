import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

const COLUMN_WIDTH = 734;

export function setCssClass(widget, cssClass, isOn) {
    if (isOn)
        widget.add_css_class(cssClass);
    else
        widget.remove_css_class(cssClass);
}

/** Button with an icon in front of its label. */
export function createActionButton(label, icon, onClicked, cssClasses = []) {
    const content = new Gtk.Box({
        spacing: 6,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });
    content.append(new Gtk.Image({ icon_name: icon, pixel_size: 16 }));
    content.append(new Gtk.Label({ label }));
    const button = new Gtk.Button({
        child: content,
        css_classes: ['frame-action-button', ...cssClasses],
    });
    button.connect('clicked', onClicked);
    return button;
}

/**
 * Row of round buttons with glowing icons. The label of a button appears next to
 * the row right away when the pointer or keyboard focus is on it.
 *
 * @param {{icon: Gtk.Widget, label: string, onClicked: Function}[]} buttons
 */
export function createGlowButtons(buttons) {
    const text = new Gtk.Label({ css_classes: ['glow-button-label'] });
    const revealer = new Gtk.Revealer({
        child: text,
        transition_type: Gtk.RevealerTransitionType.CROSSFADE,
        transition_duration: 120,
        valign: Gtk.Align.CENTER,
        can_target: false,
    });
    const row = new Gtk.Box({ spacing: 6 });
    row.append(revealer);
    for (const { icon, label, onClicked } of buttons) {
        const button = new Gtk.Button({
            child: icon,
            css_classes: ['frame-round-button', 'frame-glow-button'],
        });
        button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
        button.connect('clicked', onClicked);
        button.connect('state-flags-changed', () => {
            const active = Gtk.StateFlags.PRELIGHT | Gtk.StateFlags.FOCUS_VISIBLE;
            if (button.get_state_flags() & active) {
                text.label = label;
                revealer.reveal_child = true;
            } else if (text.label === label) {
                revealer.reveal_child = false;
            }
        });
        row.append(button);
    }
    return row;
}

/** Centered column of a readable width, with room for a scroll bar next to it. */
export const createColumn = child => new Adw.Clamp({
    child,
    maximum_size: COLUMN_WIDTH,
    tightening_threshold: COLUMN_WIDTH,
    margin_start: 24,
    margin_end: 24,
});

export function openUri(window, uri) {
    new Gtk.UriLauncher({ uri }).launch(window, null, null);
}

/** Let the mouse wheel scroll the page instead of changing what it passes. */
export function ignoreWheel(widget) {
    const controllers = widget.observe_controllers();
    for (let i = controllers.get_n_items() - 1; i >= 0; i--) {
        const controller = controllers.get_item(i);
        if (controller instanceof Gtk.EventControllerScroll)
            controller.propagation_phase = Gtk.PropagationPhase.NONE;
    }
}

/** Call `callback` for every click in the window that isn't on `widget`. */
export function onClickOutside(widget, callback) {
    let window = null;
    const click = new Gtk.GestureClick({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
    });
    click.connect('pressed', (_gesture, _count, x, y) => {
        const target = window.pick(x, y, Gtk.PickFlags.DEFAULT);
        if (!target || (target !== widget && !target.is_ancestor(widget)))
            callback();
    });
    widget.connect('realize', () => {
        if (window)
            return;
        window = widget.get_root();
        window.add_controller(click);
    });
}
