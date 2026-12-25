import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { ImageCache } from './lib/cache.js';
import { showAboutWindow, SUPPORT_URI } from './lib/prefs/aboutWindow.js';
import { createAddTile, FrameTile } from './lib/prefs/frameTile.js';
import { createHeartIcon } from './lib/prefs/glowIcons.js';
import { lightIcons } from './lib/prefs/pointerLight.js';
import { createActionButton } from './lib/prefs/widgets.js';
import { createProfile, loadProfiles, saveProfiles } from './lib/profiles.js';

const SAVE_DELAY_MS = 120;
const NEW_FRAME_OFFSET = 40;
// Distance of the close button from the edge of the window.
const WINDOW_BUTTON_MARGIN = 11;

Gio._promisify(Gtk.FileDialog.prototype, 'select_folder', 'select_folder_finish');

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
        // Functions that load the active frame's settings into the controls.
        this._controlUpdaters = [];
        this._updatingControls = false;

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
        this._stack.add_named(this._createSettingsPage(), 'settings');
        const aboutButton = new Gtk.Button({
            icon_name: 'help-about-symbolic',
            tooltip_text: _('About'),
            css_classes: ['frame-round-button'],
        });
        aboutButton.connect('clicked', () => this._showAbout());

        const heart = createHeartIcon();
        const supportButton = new Gtk.Button({
            child: heart,
            tooltip_text: _('Buy Me a Coffee'),
            css_classes: ['frame-round-button'],
        });
        supportButton.connect('clicked', () => new Gtk.UriLauncher({
            uri: SUPPORT_URI,
        }).launch(window, null, null));

        const cornerButtons = new Gtk.Box({
            spacing: 6,
            halign: Gtk.Align.END,
            valign: Gtk.Align.END,
            margin_end: WINDOW_BUTTON_MARGIN,
            margin_bottom: WINDOW_BUTTON_MARGIN,
        });
        cornerButtons.append(supportButton);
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
        lightIcons(window, [heart]);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (_controller, x, y) => this._setPointer({ x, y }));
        motion.connect('leave', () => this._setPointer(null));
        window.add_controller(motion);

        this._rebuildTiles();
        this._updateControls();

        window.connect('close-request', () => {
            if (this._saveId)
                this._save();
            for (const tile of this._tiles.values())
                tile.destroy();
            this._imageCache.destroy();
            this._imageCache = null;
            Gtk.StyleContext.remove_provider_for_display(display, style);
            this._window = null;
            this._settings = null;
            this._tiles = null;
            this._stack = null;
            this._about = null;
            this._controlUpdaters = null;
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
        this._updateControls();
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

    _setValue(key, value) {
        const profile = this._activeProfile;
        if (this._updatingControls || !profile || profile[key] === value)
            return;
        profile[key] = value;
        this._tiles.get(profile.id).update(profile);
        // Wait for a pause while a control is being dragged.
        if (this._saveId)
            GLib.Source.remove(this._saveId);
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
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
            margin_bottom: 12,
        });
        header.append(new Gtk.Label({
            label: _('Image Frames'),
            xalign: 0,
            css_classes: ['title-1'],
        }));
        header.append(new Gtk.Label({
            label: _('Create and edit image frames for your desktop.'),
            xalign: 0,
            wrap: true,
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

    // Settings page -----------------------------------------------------------

    _updateControls() {
        const profile = this._activeProfile;
        if (!profile)
            return;
        this._updatingControls = true;
        this._controlUpdaters.forEach(update => update(profile));
        this._updatingControls = false;
    }

    _createSettingsPage() {
        const groups = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 18,
            margin_start: 6,
            margin_end: 6,
            margin_bottom: 12,
        });
        const addGroup = (title, description, rows) => {
            const group = new Adw.PreferencesGroup({ title, description });
            rows.forEach(row => group.add(row));
            groups.append(group);
        };
        addGroup(_('Frame'), _('Choose whether this frame is hidden on the desktop.'), [
            this._createHiddenRow(),
        ]);
        addGroup(_('Image'), _('Choose the folder that supplies images for this frame.'), [
            this._createFolderRow(),
        ]);
        addGroup(_('Layout'), _('Adjust the frame size, position, aspect ratio, and corners.'), [
            this._createSpinRow('widgetSize', _('Widget Size (px)'),
                _('Controls the overall footprint of the frame'), 50, 2000, 1, 10),
            this._createSpinRow('widgetPositionX', _('X Position (px)'), '', 0, 100000, 5, 50),
            this._createSpinRow('widgetPositionY', _('Y Position (px)'), '', 0, 100000, 5, 50),
            this._createSliderRow('widgetAspectRatio', _('Aspect Ratio'),
                _('Width relative to height (1.0 = square)'), 0.25, 4, 0.01, 2),
            this._createSliderRow('widgetCornerRadius', _('Corner Radius (%)'),
                _('Percentage of the shortest side'), 0, 100, 1, 0),
        ]);
        addGroup(_('Image Changes'), _('Set how often images change and how the transition looks.'), [
            this._createSpinRow('widgetTimeout', _('Refresh Interval (s)'),
                _('How often a new random image is selected'), 5, 100000, 5, 60),
            this._createSpinRow('fadeDuration', _('Fade Duration (ms)'),
                _('Set to 0 to change images instantly'), 0, 3000, 50, 500),
        ]);
        addGroup(_('Actions'), _('Use this button to remove the currently selected frame.'), [
            this._createDeleteButton(),
        ]);

        const page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
        page.append(this._createSettingsHeader());
        page.append(new Gtk.ScrolledWindow({
            child: groups,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            overlay_scrolling: false,
        }));
        return page;
    }

    _createSettingsHeader() {
        const back = new Gtk.Button({
            icon_name: 'go-previous-symbolic',
            tooltip_text: _('Back to image frames'),
            valign: Gtk.Align.CENTER,
            css_classes: ['frame-round-button'],
        });
        back.connect('clicked', () => {
            this._stack.visible_child_name = 'dashboard';
        });

        this._title = new Gtk.Label({
            ellipsize: Pango.EllipsizeMode.END,
            max_width_chars: 40,
            css_classes: ['title-1'],
        });
        this._controlUpdaters.push(({ name }) => {
            this._title.label = name || _('Image frame');
        });
        const titleContent = new Gtk.Box({ spacing: 10 });
        titleContent.append(this._title);
        titleContent.append(new Gtk.Image({
            icon_name: 'document-edit-symbolic',
            pixel_size: 16,
        }));
        const titleButton = new Gtk.Button({
            child: titleContent,
            tooltip_text: _('Edit frame title'),
            css_classes: ['frame-title-button'],
        });
        titleButton.connect('clicked', () => this._askForName());
        return new Gtk.CenterBox({
            start_widget: back,
            center_widget: titleButton,
            margin_bottom: 12,
        });
    }

    _createHiddenRow() {
        const row = new Adw.SwitchRow({
            title: _('Hidden on Desktop'),
            subtitle: _('Hide this frame from the desktop without deleting it'),
        });
        row.connect('notify::active', () => this._setValue('visible', !row.active));
        this._controlUpdaters.push(({ visible }) => {
            row.active = !visible;
        });
        return row;
    }

    _createFolderRow() {
        const row = new Adw.ActionRow({ title: _('Folder'), use_markup: false });
        const button = createActionButton(
            _('Choose Folder'), 'folder-open-symbolic', async () => {
                const { imagePath } = this._activeProfile;
                const dialog = new Gtk.FileDialog({ title: _('Select Image Folder') });
                if (imagePath)
                    dialog.initial_folder = Gio.File.new_for_path(imagePath);
                try {
                    const folder = await dialog.select_folder(this._window, null);
                    const path = folder.get_path();
                    // No path: a network location that isn't mounted.
                    if (!path || !this._window)
                        return;
                    row.subtitle = path;
                    this._setValue('imagePath', path);
                } catch (error) {
                    if (!error.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        console.warn(`Unable to choose a folder: ${error}`);
                }
            }
        );
        button.valign = Gtk.Align.CENTER;
        row.add_suffix(button);
        this._controlUpdaters.push(({ imagePath }) => {
            row.subtitle = imagePath;
        });
        return row;
    }

    _createSpinRow(key, title, subtitle, lower, upper, step, page) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            adjustment: new Gtk.Adjustment({
                lower, upper, step_increment: step, page_increment: page,
            }),
        });
        row.connect('notify::value', () => this._setValue(key, Math.round(row.value)));
        this._controlUpdaters.push(profile => {
            row.value = profile[key];
        });
        return row;
    }

    _createSliderRow(key, title, subtitle, lower, upper, step, digits) {
        const scale = new Gtk.Scale({
            adjustment: new Gtk.Adjustment({
                lower, upper, step_increment: step, page_increment: step * 10,
            }),
            digits,
            draw_value: true,
            value_pos: Gtk.PositionType.RIGHT,
            hexpand: true,
            valign: Gtk.Align.CENTER,
        });
        scale.connect('value-changed', () => this._setValue(key, scale.get_value()));
        this._controlUpdaters.push(profile => scale.set_value(profile[key]));
        const row = new Adw.ActionRow({ title, subtitle, activatable_widget: scale });
        row.add_suffix(scale);
        return row;
    }

    _createDeleteButton() {
        const button = createActionButton(
            _('Delete selected frame'), 'user-trash-symbolic',
            () => this._confirmDelete(), ['destructive-action']
        );
        button.set({ halign: Gtk.Align.START, margin_bottom: 12 });
        this._controlUpdaters.push(() => {
            button.sensitive = this._profiles.length > 1;
        });
        return button;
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
                this._setValue('name', entry.text.trim());
                this._title.label = this._activeProfile.name;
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
