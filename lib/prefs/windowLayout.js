// Puts the About button into the settings window.
import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { createInfoIcon } from './glowIcons.js';
import { lightIcons } from './pointerLight.js';

// How far away the pointer is when the light is at the rim of an icon, in pixels.
const LIGHT_RANGE = 110;

// First widget of a type, at any depth.
function findWidget(widget, type) {
    if (widget instanceof type)
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const found = findWidget(child, type);
        if (found)
            return found;
    }
    return null;
}

/** Add the About button to the title bar. Help and support are in its window. */
export function addAboutButton(window, onClicked) {
    const icon = createInfoIcon();
    // The window is large, so the light would hardly move at its edge.
    icon.lightRange = LIGHT_RANGE;
    const label = _('About');
    const button = new Gtk.Button({
        child: icon,
        tooltip_text: label,
        valign: Gtk.Align.CENTER,
        css_classes: ['flat', 'image-button'],
    });
    button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
    button.connect('clicked', onClicked);
    findWidget(window.content, Adw.HeaderBar).pack_end(button);
    lightIcons(window, [icon]);
}
