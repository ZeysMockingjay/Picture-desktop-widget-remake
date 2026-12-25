import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { createBugIcon, createHeartIcon } from './glowIcons.js';
import { lightIcons } from './pointerLight.js';

/** List row that opens a web page. */
function createLinkRow(window, icon, title, subtitle, uri) {
    icon.add_css_class('about-badge');
    const row = new Adw.ActionRow({ title, subtitle, activatable: true });
    row.add_prefix(icon);
    row.add_suffix(new Gtk.Image({
        icon_name: 'adw-external-link-symbolic',
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    }));
    row.connect('activated', () =>
        new Gtk.UriLauncher({ uri }).launch(window, null, null));
    return row;
}

// GNOME 46 leaves "donations" out of the metadata given to preferences.
export const SUPPORT_URI = 'https://buymeacoffee.com/MaximilianRosenbaum';

/** Show version, credits and links, laid out like GNOME's own About dialogs. */
export function showAboutWindow(parent, { path, metadata }) {
    const view = new Adw.ToolbarView();
    view.add_top_bar(new Adw.HeaderBar({ show_title: false }));
    const window = new Adw.Window({
        title: _('About'),
        transient_for: parent,
        resizable: false,
        default_width: 400,
        content: view,
    });
    const escape = new Gtk.ShortcutController();
    escape.add_shortcut(Gtk.Shortcut.new(
        Gtk.ShortcutTrigger.parse_string('Escape'),
        Gtk.NamedAction.new('window.close')
    ));
    window.add_controller(escape);

    const content = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        margin_bottom: 24,
        margin_start: 24,
        margin_end: 24,
    });
    content.append(new Gtk.Image({
        file: `${path}/icon.png`,
        pixel_size: 96,
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
        css_classes: ['icon-dropshadow'],
    }));
    content.append(new Gtk.Label({
        // Two lines of similar length.
        label: _('Picture Desktop\nWidget Remake'),
        wrap: true,
        justify: Gtk.Justification.CENTER,
        margin_top: 18,
        css_classes: ['title-1'],
    }));
    content.append(new Gtk.Label({
        label: 'Maximilian Rosenbaum',
        margin_top: 6,
    }));

    const version = metadata['version-name'] ?? `${metadata.version}`;
    content.append(new Gtk.Label({
        label: version,
        halign: Gtk.Align.CENTER,
        margin_top: 18,
        css_classes: ['about-version'],
    }));

    const icons = [createBugIcon(), createHeartIcon()];
    const links = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        margin_top: 30,
        css_classes: ['boxed-list'],
    });
    links.append(createLinkRow(
        window, icons[0], _('Report a Bug'), _('Tell me what went wrong on GitHub'),
        `${metadata.url}/issues`
    ));
    links.append(createLinkRow(
        window, icons[1], _('Buy Me a Coffee'),
        _('Built in my free time, fuelled by coffee'),
        SUPPORT_URI
    ));
    content.append(links);
    content.append(new Gtk.Label({
        label: _('Based on Picture Desktop Widget by GaszokS'),
        margin_top: 18,
        css_classes: ['caption', 'dim-label'],
    }));
    view.content = content;

    lightIcons(window, icons);
    window.present();
    return window;
}
