import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { ImageCache } from './lib/cache.js';
import { DESIGNS, getDesign, HIGHLIGHT_KEYS } from './lib/highlight.js';
import { getIssuesUri, showAboutWindow, SUPPORT_URI } from './lib/prefs/aboutWindow.js';
import { FrameSettings } from './lib/prefs/frameSettings.js';
import { createAddTile, FrameTile } from './lib/prefs/frameTile.js';
import { createBugIcon, createHeartIcon, createInfoIcon } from './lib/prefs/glowIcons.js';
import { lightIcons } from './lib/prefs/pointerLight.js';
import { showWelcome } from './lib/prefs/welcome.js';
import { createColumn, createGlowButtons, openUri } from './lib/prefs/widgets.js';
import { createProfile, loadProfiles, saveProfiles } from './lib/profiles.js';

const SAVE_INTERVAL_MS = 60;
// New frames are placed a little below and beside the last one, then start over.
const NEW_FRAME_OFFSET = 40;
const NEW_FRAME_PLACES = 10;
// Distance of the close button from the edge of the window.
const WINDOW_BUTTON_MARGIN = 11;
// How far away the pointer is when the light is at the rim of an icon, in pixels.
const CORNER_LIGHT_RANGE = 110;
// Keeps the page above the buttons at the bottom of the window.
const BUTTON_BAR_HEIGHT = 30;

export default class PictureDesktopWidgetPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._window = window;
        this._settings = this.getSettings();
        this._profiles = loadProfiles(this._settings);
        this._activeId = this._settings.get_string('active-profile-id');
        this._imageCache = new ImageCache(`${this.path}/lib/scaleImage.js`, 3);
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
            margin_bottom: BUTTON_BAR_HEIGHT,
        });
        this._stack.add_named(this._createDashboard(), 'dashboard');
        this._page = new FrameSettings(window, this._imageCache, {
            onBack: () => {
                this._stack.visible_child_name = 'dashboard';
            },
            onDelete: () => this._confirmDelete(),
            getLook: () => DESIGNS[getDesign(this._settings)],
            onChange: changes => this._change([this._activeProfile], changes),
            onReset: defaults => this._changeWithUndo([this._activeProfile], defaults,
                _('“%s” is back to its defaults').format(this._activeName)),
            onShare: () => {
                const source = this._activeProfile;
                this._changeWithUndo(this._profiles,
                    Object.fromEntries(HIGHLIGHT_KEYS.map(key => [key, source[key]])),
                    _('All frames have the highlight of “%s” now').format(this._activeName));
            },
        });
        this._stack.add_named(this._page.widget, 'settings');
        const bug = createBugIcon();
        const heart = createHeartIcon();
        const info = createInfoIcon();
        const cornerButtons = createGlowButtons([
            {
                icon: bug,
                label: _('Suggestions / Bug reports'),
                onClicked: () => openUri(window, getIssuesUri(this.metadata)),
            },
            {
                icon: heart,
                label: _('Support my work'),
                onClicked: () => openUri(window, SUPPORT_URI),
            },
            { icon: info, label: _('About'), onClicked: () => this._showAbout() },
        ]);
        cornerButtons.set({
            halign: Gtk.Align.END,
            valign: Gtk.Align.END,
            margin_end: WINDOW_BUTTON_MARGIN,
            margin_bottom: WINDOW_BUTTON_MARGIN,
        });

        const group = new Adw.PreferencesGroup();
        group.add(this._stack);
        const page = new Adw.PreferencesPage({ title: _('Your Frames') });
        page.add(group);
        window.set_default_size(900, 800);
        window.add(page);
        // Use the whole width, so scroll bars are at the edge of the window.
        const clamp = this._stack.get_ancestor(Adw.Clamp);
        clamp?.set({ maximum_size: 10000, tightening_threshold: 10000 });

        // Keep these buttons in the corner, on top of the window's content.
        const overlay = new Gtk.Overlay();
        const { content } = window;
        window.content = overlay;
        overlay.child = content;
        overlay.add_overlay(cornerButtons);
        const icons = [bug, heart, info];
        // The window is large, so the light would hardly move in its corner.
        icons.forEach(icon => {
            icon.lightRange = CORNER_LIGHT_RANGE;
        });
        lightIcons(window, icons);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (_controller, x, y) => this._setPointer({ x, y }));
        motion.connect('leave', () => this._setPointer(null));
        window.add_controller(motion);

        this._updateTiles();
        this._updatePage();

        // Once, and only when there is a window to be in front of.
        if (!this._settings.get_boolean('welcome-shown')) {
            window.connect('map', () => {
                if (this._settings.get_boolean('welcome-shown'))
                    return;
                this._settings.set_boolean('welcome-shown', true);
                this._showWelcome();
            });
        }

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

    get _activeName() {
        return this._activeProfile.name || _('Frame');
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
        const position =
            100 + this._profiles.length % NEW_FRAME_PLACES * NEW_FRAME_OFFSET;
        const profile = createProfile({
            ...DESIGNS[getDesign(this._settings)],
            name: `Frame ${number}`,
            widgetPositionX: position,
            widgetPositionY: position,
        });
        this._profiles.push(profile);
        this._save();
        this._updateTiles();
        this._selectFrame(profile.id);
        this._stack.visible_child_name = 'settings';
    }

    _deleteActiveFrame() {
        const index = this._profiles.indexOf(this._activeProfile);
        this._profiles.splice(index, 1);
        this._save();
        this._updateTiles();
        this._selectFrame(this._profiles[Math.max(0, index - 1)].id);
        this._stack.visible_child_name = 'dashboard';
    }

    _change(profiles, changes) {
        const different = profiles.filter(profile =>
            Object.entries(changes).some(([key, value]) => profile[key] !== value));
        if (different.length === 0)
            return;
        for (const profile of different) {
            Object.assign(profile, changes);
            this._tiles.get(profile.id).update(profile);
        }
        this._updatePage();
        // Not on every step, but often enough for the desktop to keep up.
        this._saveId ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_INTERVAL_MS, () => {
            this._saveId = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
    }

    _changeWithUndo(profiles, changes, title) {
        const previous = profiles.map(profile => [
            profile.id,
            Object.fromEntries(Object.keys(changes).map(key => [key, profile[key]])),
        ]);
        this._change(profiles, changes);
        const toast = new Adw.Toast({ title, button_label: _('Undo'), use_markup: false });
        toast.connect('button-clicked', () => {
            for (const [id, values] of previous)
                this._change(this._profiles.filter(profile => profile.id === id), values);
        });
        this._window.add_toast(toast);
    }

    _updatePage() {
        // None before the extension was turned on for the first time.
        if (!this._activeProfile)
            return;
        this._page.show(this._activeProfile,
            this._profiles.filter(profile => profile !== this._activeProfile));
    }

    // Frames were edited on the desktop.
    _reload() {
        const profiles = loadProfiles(this._settings);
        if (this._saveId || profiles.length === 0 ||
            JSON.stringify(profiles) === JSON.stringify(this._profiles))
            return;
        this._profiles = profiles;
        this._updateTiles();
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
            label: _('Your Frames'),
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
        this._addTile(createAddTile(() => this._addFrame()));
        box.append(header);
        box.append(new Gtk.ScrolledWindow({
            child: createColumn(this._tileBox),
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        }));
        return box;
    }

    _addTile(child) {
        this._tileBox.append(new Gtk.FlowBoxChild({ child, halign: Gtk.Align.CENTER }));
    }

    // One tile for every frame, with its current settings.
    _updateTiles() {
        for (const [id, tile] of this._tiles) {
            if (this._profiles.some(profile => profile.id === id))
                continue;
            tile.destroy();
            this._tileBox.remove(tile.button.get_parent());
            this._tiles.delete(id);
        }
        for (const profile of this._profiles) {
            const { id } = profile;
            if (this._tiles.has(id)) {
                this._tiles.get(id).update(profile);
                continue;
            }
            const tile = new FrameTile(profile, this._imageCache, () => {
                this._selectFrame(id);
                this._stack.visible_child_name = 'settings';
            });
            tile.setSelected(profile === this._activeProfile);
            this._tiles.set(id, tile);
            this._addTile(tile.button);
        }
    }

    _setPointer(point) {
        const onDashboard = this._stack.visible_child_name === 'dashboard';
        for (const tile of this._tiles.values())
            tile.setPointer(this._window, onDashboard ? point : null);
        this._page.setPointer(onDashboard ? null : point);
    }

    _showAbout() {
        if (!this._about) {
            this._about = showAboutWindow(this._window, this, () => this._showWelcome());
            this._about.connect('close-request', () => {
                this._about = null;
                return false;
            });
        }
        this._about.present();
    }

    _showWelcome() {
        const frames = this._profiles;
        const isPlain = frames.length
            ? frames.every(({ lineStrength, highlight }) => !lineStrength && !highlight)
            : getDesign(this._settings) === 'gnome';
        showWelcome(this._window, isPlain ? 'gnome' : 'highlight', design => {
            this._settings.set_string('design', design);
            this._change(this._profiles, DESIGNS[design]);
        });
    }

    _confirmDelete() {
        const dialog = new Adw.AlertDialog({
            heading: _('Delete this frame?'),
            body: _('The frame “%s” and all its settings will be removed. Your pictures stay.')
                .format(this._activeName),
            close_response: 'cancel',
            default_response: 'cancel',
        });
        dialog.add_response('cancel', _('_Cancel'));
        dialog.add_response('delete', _('_Delete'));
        dialog.set_response_appearance('delete', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response::delete', () => this._deleteActiveFrame());
        dialog.present(this._window);
    }
}
