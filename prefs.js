import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { ImageCache } from './lib/cache.js';
import { getIssuesUri, showAboutWindow, SUPPORT_URI } from './lib/prefs/aboutWindow.js';
import { FrameSettings } from './lib/prefs/frameSettings.js';
import { createAddTile, FrameTile } from './lib/prefs/frameTile.js';
import { createBugIcon, createHeartIcon } from './lib/prefs/glowIcons.js';
import { lightIcons } from './lib/prefs/pointerLight.js';
import { createLinkButton } from './lib/prefs/widgets.js';
import { createProfile, loadProfiles, saveProfiles } from './lib/profiles.js';

const SAVE_INTERVAL_MS = 60;
const NEW_FRAME_OFFSET = 40;
// Distance of the close button from the edge of the window.
const WINDOW_BUTTON_MARGIN = 11;

export default class PictureDesktopWidgetPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._window = window;
        this._settings = this.getSettings();
        this._profiles = loadProfiles(this._settings);
        this._activeId = this._settings.get_string('active-profile-id');
        this._imageCache = new ImageCache(`${this.path}/lib/scaleImage.js`);
        this._tiles = new Map();
        this._about = null;
        this._saveId = 0;

        const style = new Gtk.CssProvider();
        style.load_from_path(`${this.path}/lib/prefs/style.css`);
        const display = Gdk.Display.get_default();
        Gtk.StyleContext.add_provider_for_display(
            display, style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        );

        this._stack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.SLIDE_LEFT_RIGHT,
            transition_duration: 320,
            vexpand: true,
        });
        this._stack.add_named(this._createDashboard(), 'dashboard');
        this._page = new FrameSettings(window, this._imageCache, {
            onBack: () => {
                this._stack.visible_child_name = 'dashboard';
            },
            onRename: () => this._askForName(),
            onDelete: () => this._confirmDelete(),
            onSelect: id => this._selectFrame(id),
            onChange: changes => this._change(changes),
        });
        this._stack.add_named(this._page.widget, 'settings');
        const aboutButton = new Gtk.Button({
            icon_name: 'help-about-symbolic',
            tooltip_text: _('About'),
            css_classes: ['frame-round-button'],
        });
        aboutButton.connect('clicked', () => this._showAbout());

        const bug = createBugIcon();
        const heart = createHeartIcon();
        const cornerButtons = new Gtk.Box({
            spacing: 6,
            halign: Gtk.Align.END,
            valign: Gtk.Align.END,
            margin_end: WINDOW_BUTTON_MARGIN,
            margin_bottom: WINDOW_BUTTON_MARGIN,
        });
        cornerButtons.append(createLinkButton(
            window, bug, _('Report a Bug'), getIssuesUri(this.metadata)
        ));
        cornerButtons.append(createLinkButton(
            window, heart, _('Buy Me a Coffee'), SUPPORT_URI
        ));
        cornerButtons.append(aboutButton);

        const group = new Adw.PreferencesGroup();
        group.add(this._stack);
        const page = new Adw.PreferencesPage({ title: _('Image Frames') });
        page.add(group);
        window.set_default_size(900, 800);
        window.add(page);

        // Keep these buttons in the corner, on top of the window's content.
        const overlay = new Gtk.Overlay();
        const { content } = window;
        window.content = overlay;
        overlay.child = content;
        overlay.add_overlay(cornerButtons);
        lightIcons(window, [bug, heart]);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (_controller, x, y) => this._setPointer({ x, y }));
        motion.connect('leave', () => this._setPointer(null));
        window.add_controller(motion);

        this._rebuildTiles();
        this._updatePage();

        const settingsId = this._settings.connect(
            'changed::widget-profiles', () => this._reload()
        );
        window.connect('close-request', () => {
            if (this._saveId)
                this._save();
            for (const tile of this._tiles.values())
                tile.destroy();
            this._page.destroy();
            this._settings.disconnect(settingsId);
            this._imageCache.destroy();
            this._imageCache = null;
            Gtk.StyleContext.remove_provider_for_display(display, style);
            this._window = null;
            this._settings = null;
            this._tiles = null;
            this._stack = null;
            this._about = null;
            this._page = null;
        });
    }

    // Frames ------------------------------------------------------------------

    get _activeProfile() {
        return this._profiles.find(({ id }) => id === this._activeId) ??
            this._profiles[0];
    }

    _selectFrame(id) {
        this._activeId = id;
        this._settings.set_string('active-profile-id', id);
        for (const [tileId, tile] of this._tiles)
            tile.setSelected(tileId === id);
        this._updatePage();
    }

    _addFrame() {
        const names = new Set(this._profiles.map(({ name }) => name));
        let number = 1;
        while (names.has(`Frame ${number}`))
            number++;
        const position = 100 + this._profiles.length * NEW_FRAME_OFFSET;
        const profile = createProfile({
            name: `Frame ${number}`,
            widgetPositionX: position,
            widgetPositionY: position,
        });
        this._profiles.push(profile);
        this._save();
        this._rebuildTiles();
        this._selectFrame(profile.id);
        this._stack.visible_child_name = 'settings';
    }

    _deleteActiveFrame() {
        const index = this._profiles.indexOf(this._activeProfile);
        this._profiles.splice(index, 1);
        this._save();
        this._rebuildTiles();
        this._selectFrame(this._profiles[Math.max(0, index - 1)].id);
        this._stack.visible_child_name = 'dashboard';
    }

    _change(changes) {
        const profile = this._activeProfile;
        if (Object.entries(changes).every(([key, value]) => profile[key] === value))
            return;
        Object.assign(profile, changes);
        this._tiles.get(profile.id).update(profile);
        this._updatePage();
        // Not on every step, but often enough for the desktop to keep up.
        this._saveId ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_INTERVAL_MS, () => {
            this._saveId = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
    }

    _updatePage() {
        // None before the extension was turned on for the first time.
        if (!this._activeProfile)
            return;
        this._page.show(this._profiles, this._activeProfile);
        this._page.setCanDelete(this._profiles.length > 1);
    }

    // Frames were moved on the desktop.
    _reload() {
        const profiles = loadProfiles(this._settings);
        if (this._saveId || profiles.length === 0 ||
            JSON.stringify(profiles) === JSON.stringify(this._profiles))
            return;
        this._profiles = profiles;
        this._rebuildTiles();
        this._updatePage();
    }

    _save() {
        if (this._saveId)
            GLib.Source.remove(this._saveId);
        this._saveId = 0;
        saveProfiles(this._settings, this._profiles);
    }

    // Dashboard ---------------------------------------------------------------

    _createDashboard() {
        const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 18 });
        const header = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            margin_top: 6,
            margin_bottom: 12,
        });
        header.append(new Gtk.Label({
            label: _('Image Frames'),
            css_classes: ['title-1'],
        }));
        header.append(new Gtk.Label({
            label: _('Choose a frame to edit it, or add a new one.'),
            wrap: true,
            justify: Gtk.Justification.CENTER,
            css_classes: ['dim-label'],
        }));
        this._tileBox = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE,
            valign: Gtk.Align.START,
            row_spacing: 6,
            column_spacing: 12,
            min_children_per_line: 2,
            max_children_per_line: 2,
            css_classes: ['frame-dashboard'],
        });
        box.append(header);
        box.append(new Gtk.ScrolledWindow({
            child: this._tileBox,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        }));
        return box;
    }

    _rebuildTiles() {
        for (const tile of this._tiles.values())
            tile.destroy();
        this._tiles.clear();
        this._tileBox.remove_all();

        const append = child => this._tileBox.append(
            new Gtk.FlowBoxChild({ child, halign: Gtk.Align.CENTER })
        );
        append(createAddTile(() => this._addFrame()));
        for (const profile of this._profiles) {
            const tile = new FrameTile(profile, this._imageCache, () => {
                this._selectFrame(profile.id);
                this._stack.visible_child_name = 'settings';
            });
            tile.setSelected(profile === this._activeProfile);
            this._tiles.set(profile.id, tile);
            append(tile.button);
        }
    }

    _setPointer(point) {
        const onDashboard = this._stack.visible_child_name === 'dashboard';
        for (const tile of this._tiles.values())
            tile.setPointer(this._window, onDashboard ? point : null);
    }

    _showAbout() {
        if (!this._about) {
            this._about = showAboutWindow(this._window, this);
            this._about.connect('close-request', () => {
                this._about = null;
                return false;
            });
        }
        this._about.present();
    }

    // Dialogs -----------------------------------------------------------------

    _createDialog(heading, body, response, label, appearance, onConfirmed) {
        const dialog = new Adw.AlertDialog({ heading, body, close_response: 'cancel' });
        dialog.add_response('cancel', _('_Cancel'));
        dialog.add_response(response, label);
        dialog.set_response_appearance(response, appearance);
        dialog.connect(`response::${response}`, onConfirmed);
        return dialog;
    }

    _confirmDelete() {
        const dialog = this._createDialog(
            _('Delete image frame?'),
            _('The frame “%s” and all its settings will be removed.')
                .format(this._activeProfile.name || _('Image frame')),
            'remove', _('_Delete'), Adw.ResponseAppearance.DESTRUCTIVE,
            () => this._deleteActiveFrame()
        );
        dialog.default_response = 'cancel';
        dialog.present(this._window);
    }

    _askForName() {
        const entry = new Adw.EntryRow({
            title: _('Frame name'),
            text: this._activeProfile.name,
            activates_default: true,
        });
        // A list is what gives the row its large, rounded background.
        const list = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            width_request: 360,
            css_classes: ['boxed-list'],
        });
        list.append(entry);
        const dialog = this._createDialog(
            _('Edit frame title'), '',
            'save', _('_Save'), Adw.ResponseAppearance.SUGGESTED,
            () => {
                this._change({ name: entry.text.trim() });
            }
        );
        const updateSensitivity = () =>
            dialog.set_response_enabled('save', entry.text.trim().length > 0);
        entry.connect('changed', updateSensitivity);
        updateSensitivity();
        dialog.set({ extra_child: list, default_response: 'save', focus_widget: entry });
        dialog.present(this._window);
    }
}
