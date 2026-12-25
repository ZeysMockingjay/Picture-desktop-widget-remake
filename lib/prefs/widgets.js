import Gtk from 'gi://Gtk';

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

/** Round button with a glowing icon that opens a web page. */
export function createLinkButton(window, icon, tooltip, uri) {
    const button = new Gtk.Button({
        child: icon,
        tooltip_text: tooltip,
        css_classes: ['frame-round-button', 'frame-glow-button'],
    });
    button.connect('clicked', () => openUri(window, uri));
    return button;
}

export function openUri(window, uri) {
    new Gtk.UriLauncher({ uri }).launch(window, null, null);
}

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
