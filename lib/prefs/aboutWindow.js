import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { createBugIcon, createHeartIcon, createInfoIcon } from './glowIcons.js';
import { createLogo } from './logo.js';
import { lightIcons } from './pointerLight.js';
import { openUri } from './widgets.js';

function createRow(icon, title, subtitle, endIcon, onActivated) {
    icon.add_css_class('about-badge');
    const row = new Adw.ActionRow({ title, subtitle, activatable: true });
    row.add_prefix(icon);
    row.add_suffix(new Gtk.Image({
        icon_name: endIcon,
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    }));
    row.connect('activated', onActivated);
    return row;
}

/** Button that opens a web page. */
function createLinkButton(window, icon, label, uri) {
    const content = new Gtk.Box({ spacing: 10, halign: Gtk.Align.CENTER });
    content.append(icon);
    content.append(new Gtk.Label({ label }));
    const button = new Gtk.Button({
        child: content,
        css_classes: ['about-button'],
    });
    button.connect('clicked', () => openUri(window, uri));
    return button;
}

// GNOME 46 leaves "donations" out of the metadata given to preferences.
const SUPPORT_URI = 'https://buymeacoffee.com/MaximilianRosenbaum';
const getIssuesUri = metadata => `${metadata.url}/issues`;

/** Show version, credits and links, laid out like GNOME's own About dialogs. */
export function showAboutWindow(parent, { metadata }, onWelcome) {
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
    const logo = createLogo(96);
    content.append(logo);
    content.append(new Gtk.Label({
        // Two lines of similar length.
        label: _('Picture Desktop\nWidget Remake'),
        wrap: true,
        justify: Gtk.Justification.CENTER,
        margin_top: 18,
        css_classes: ['title-1'],
    }));
    content.append(new Gtk.Label({
        label: _('by %s').format('Maximilian Rosenbaum'),
        margin_top: 6,
    }));

    const version = metadata['version-name'] ?? `${metadata.version}`;
    content.append(new Gtk.Label({
        label: version,
        halign: Gtk.Align.CENTER,
        margin_top: 18,
        css_classes: ['about-version'],
    }));

    const icons = [createBugIcon(), createHeartIcon(), createInfoIcon()];
    const buttons = new Gtk.Box({ spacing: 12, homogeneous: true, margin_top: 30 });
    buttons.append(createLinkButton(
        window, icons[0], _('Report a Bug'), getIssuesUri(metadata)
    ));
    buttons.append(createLinkButton(
        window, icons[1], _('Buy Me a Coffee'), SUPPORT_URI
    ));
    content.append(buttons);
    const links = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        margin_top: 12,
        css_classes: ['boxed-list'],
    });
    links.append(createRow(
        icons[2], _('Welcome Guide'), _('Your design and first steps'), 'go-next-symbolic', () => {
            window.close();
            onWelcome();
        }
    ));
    content.append(links);
    view.content = content;

    lightIcons(window, [logo, ...icons]);
    window.present();
    return window;
}
