// Puts the buttons for help and support into the settings window.
import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { createBugIcon, createHeartIcon, createInfoIcon } from './glowIcons.js';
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

/**
 * Add the buttons for help and support to the title bar, where they are always at
 * hand and never cover the settings.
 *
 * @param {Adw.PreferencesWindow} window
 * @param {{report: Function, support: Function, about: Function}} actions
 */
export function addTitleButtons(window, actions) {
    const header = findWidget(window.content, Adw.HeaderBar);
    // Leaves enough room for the title in a narrow window.
    header.centering_policy = Adw.CenteringPolicy.LOOSE;
    const icons = [];
    const add = (icon, label, onClicked) => {
        const button = new Gtk.Button({
            child: icon,
            tooltip_text: label,
            valign: Gtk.Align.CENTER,
            css_classes: ['flat', 'image-button'],
        });
        button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
        button.connect('clicked', onClicked);
        header.pack_end(button);
        // The window is large, so the light would hardly move at its edge.
        icon.lightRange = LIGHT_RANGE;
        icons.push(icon);
    };
    // From the right
    add(createInfoIcon(), _('About'), actions.about);
    add(createHeartIcon(), _('Support my work'), actions.support);
    add(createBugIcon(), _('Suggestions / Bug reports'), actions.report);
    lightIcons(window, icons);
}
