// The page with the settings of one frame.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { getRectangle, keepOnMonitor } from '../arrange.js';
import { DesktopPreview } from './desktopPreview.js';
import { createChoice, createShapeDrawing, findClosest } from './choices.js';
import { PictureStrip } from './pictureStrip.js';
import { createShellProxy, getMonitors, getWindowId } from './shellProxy.js';
import { createActionButton } from './widgets.js';

// Shapes that differ less than this look the same.
const RATIO_TOLERANCE = 0.02;
const TRANSITION_PAUSE_MS = 400;

Gio._promisify(Gtk.FileDialog.prototype, 'select_folder', 'select_folder_finish');

function createCard(...children) {
    const row = new Gtk.ListBoxRow({ activatable: false, focusable: false });
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
        margin_top: 12,
        margin_bottom: 12,
        margin_start: 12,
        margin_end: 12,
    });
    children.forEach(child => box.append(child));
    row.child = box;
    return row;
}

const createHeading = label => new Gtk.Label({
    label,
    xalign: 0,
    hexpand: true,
});

export class FrameSettings {
    /**
     * @param {Adw.Window} window
     * @param {ImageCache} imageCache
     * @param {object} callbacks
     * @param {Function} callbacks.onBack
     * @param {Function} callbacks.onRename
     * @param {Function} callbacks.onDelete
     * @param {Function} callbacks.onSelect - called with the id of another frame
     * @param {Function} callbacks.onChange - called with changed settings
     */
    constructor(window, imageCache, callbacks) {
        this._window = window;
        this._callbacks = callbacks;
        this._profile = null;
        this._monitors = [];
        this._updating = false;
        // Functions that show the frame's settings in the controls.
        this._updaters = [];
        this._transitionId = 0;
        this._cancellable = new Gio.Cancellable();
        this._shell = createShellProxy(this._cancellable);

        this._preview = new DesktopPreview(imageCache, {
            onSelect: id => callbacks.onSelect(id),
            onChange: changes => this._change(changes),
        });
        this._strip = new PictureStrip(
            imageCache, (count, textures) => this._showPictures(count, textures)
        );
        this.widget = this._createPage();
        this.refreshMonitors();
    }

    destroy() {
        this._cancellable.cancel();
        this._preview.destroy();
        this._strip.destroy();
        this._stopTransition();
    }

    refreshMonitors() {
        getMonitors(this._shell).then(monitors => {
            if (this._cancellable.is_cancelled())
                return;
            this._monitors = monitors;
            this._preview.setMonitors(monitors);
        }).catch(logError);
    }

    show(profiles, profile) {
        this._profile = profile;
        this._updating = true;
        this._updaters.forEach(update => update(profile));
        this._updating = false;
        this._preview.setFrames(profiles, profile.id);
    }

    _change(changes) {
        if (!this._updating)
            this._callbacks.onChange(changes);
    }

    // Layout ------------------------------------------------------------------

    _createPage() {
        const groups = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 24,
            margin_start: 6,
            margin_end: 6,
            // Room for the round buttons in the corner of the window.
            margin_bottom: 48,
        });
        const addGroup = (title, ...rows) => {
            const group = new Adw.PreferencesGroup({ title });
            rows.forEach(row => group.add(row));
            groups.append(group);
        };
        groups.append(this._createDesktop());
        addGroup(_('Shape'), this._createShapeCard(), this._createCornersCard());
        addGroup(_('Pictures'), this._createFolderRow(), this._createStripRow());
        addGroup(_('Changing pictures'),
            this._createIntervalCard(), this._createTransitionCard());
        addGroup(_('On the desktop'),
            this._createSwitch('visible', _('Show this frame'),
                _('Turn off to hide it without losing its settings')),
            this._createSwitch('highlight', _('Light up the edge'),
                _('A thin line of light when the pointer is near')));
        const remove = createActionButton(
            _('Delete this frame'), 'user-trash-symbolic',
            () => this._callbacks.onDelete(), ['destructive-action']
        );
        remove.halign = Gtk.Align.CENTER;
        this.setCanDelete = canDelete => {
            remove.sensitive = canDelete;
        };
        groups.append(remove);

        const page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
        page.append(this._createHeader());
        page.append(new Gtk.ScrolledWindow({
            child: groups,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        }));
        return page;
    }

    _createHeader() {
        const back = new Gtk.Button({
            icon_name: 'go-previous-symbolic',
            tooltip_text: _('Back to image frames'),
            valign: Gtk.Align.CENTER,
            css_classes: ['frame-round-button'],
        });
        back.connect('clicked', () => this._callbacks.onBack());

        const title = new Gtk.Label({
            ellipsize: Pango.EllipsizeMode.END,
            max_width_chars: 40,
            css_classes: ['title-1'],
        });
        this._updaters.push(({ name }) => {
            title.label = name || _('Image frame');
        });
        const content = new Gtk.Box({ spacing: 10 });
        content.append(title);
        content.append(new Gtk.Image({
            icon_name: 'document-edit-symbolic',
            pixel_size: 16,
        }));
        const rename = new Gtk.Button({
            child: content,
            tooltip_text: _('Edit frame title'),
            css_classes: ['frame-title-button'],
        });
        rename.connect('clicked', () => this._callbacks.onRename());
        return new Gtk.CenterBox({ start_widget: back, center_widget: rename });
    }

    // Position and shape ------------------------------------------------------

    _createDesktop() {
        const hint = new Gtk.Label({
            label: _('Drag the frame to move it. Pull a corner to resize it, or a side to change its shape.'),
            xalign: 0,
            wrap: true,
            hexpand: true,
            css_classes: ['dim-label', 'caption'],
        });
        const move = createActionButton(
            _('Move on the desktop'), 'view-fullscreen-symbolic', () => this._startMoving()
        );
        move.valign = Gtk.Align.CENTER;
        const footer = new Gtk.Box({ spacing: 12 });
        footer.append(hint);
        footer.append(move);

        const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 10 });
        box.append(this._preview.widget);
        box.append(footer);
        return box;
    }

    _startMoving() {
        this._shell.StartMovingRemote(...getWindowId(this._window), (_result, error) => {
            if (!error || this._cancellable.is_cancelled())
                return;
            console.warn(`Unable to move frames on the desktop: ${error}`);
            this._window.add_toast(new Adw.Toast({
                title: _('Turn on the extension to move frames on the desktop'),
            }));
        });
    }

    _createShapeCard() {
        const shapes = [
            [9 / 16, _('Tall')], [3 / 4, _('Portrait')], [1, _('Square')],
            [4 / 3, _('Landscape')], [16 / 9, _('Wide')], [3, _('Panorama')],
        ];
        const choice = createChoice(shapes.map(([value, label]) => ({
            value, label, child: createShapeDrawing(value),
        })), widgetAspectRatio => {
            const { x, y } = keepOnMonitor(
                getRectangle({ ...this._profile, widgetAspectRatio }), this._monitors
            );
            this._change({ widgetAspectRatio, widgetPositionX: x, widgetPositionY: y });
        });
        this._updaters.push(({ widgetAspectRatio }) => {
            const shape = shapes.find(
                ([ratio]) => Math.abs(ratio / widgetAspectRatio - 1) < RATIO_TOLERANCE
            );
            choice.select(shape?.[0]);
        });
        return createCard(choice.widget);
    }

    _createCornersCard() {
        const scale = this._createScale(0, 100, 1);
        scale.connect('value-changed', () =>
            this._change({ widgetCornerRadius: Math.round(scale.get_value()) }));
        this._updaters.push(({ widgetCornerRadius }) =>
            scale.set_value(widgetCornerRadius));
        return this._createScaleCard(
            _('Corners'), scale, createShapeDrawing(1, 0), createShapeDrawing(1, 1)
        );
    }

    _createScale(lower, upper, step) {
        return new Gtk.Scale({
            adjustment: new Gtk.Adjustment({
                lower, upper, step_increment: step, page_increment: step * 10,
            }),
            hexpand: true,
            valign: Gtk.Align.CENTER,
        });
    }

    _createScaleCard(label, scale, start, end) {
        scale.update_property([Gtk.AccessibleProperty.LABEL], [label]);
        const box = new Gtk.Box({ spacing: 6 });
        box.append(start);
        box.append(scale);
        box.append(end);
        return createCard(createHeading(label), box);
    }

    // Pictures ----------------------------------------------------------------

    _createFolderRow() {
        const row = new Adw.ActionRow({ use_markup: false, subtitle_lines: 1 });
        row.add_prefix(new Gtk.Image({ icon_name: 'folder-pictures-symbolic' }));
        const button = createActionButton(
            _('Choose Folder'), 'folder-open-symbolic', () => this._chooseFolder()
        );
        button.valign = Gtk.Align.CENTER;
        row.add_suffix(button);
        this._folderRow = row;
        this._updaters.push(({ imagePath }) => {
            row.title = imagePath
                ? GLib.path_get_basename(imagePath)
                : _('No folder chosen');
            row.tooltip_text = imagePath;
            this._strip.setFolder(imagePath);
        });
        return row;
    }

    _createStripRow() {
        this._stripRow = new Gtk.ListBoxRow({
            child: this._strip.widget,
            activatable: false,
            focusable: false,
            visible: false,
        });
        return this._stripRow;
    }

    _showPictures(count, textures) {
        this._stripRow.visible = count > 0;
        if (count === 1)
            this._folderRow.subtitle = _('1 picture');
        else if (count > 0)
            this._folderRow.subtitle = _('%d pictures').format(count);
        else
            this._folderRow.subtitle = _('Choose a folder that contains pictures');
        this._transitionPictures.forEach((picture, index) => {
            picture.paintable = textures[index] ?? textures[0] ?? null;
        });
    }

    async _chooseFolder() {
        const { id, imagePath } = this._profile;
        const dialog = new Gtk.FileDialog({ title: _('Select Image Folder') });
        if (imagePath)
            dialog.initial_folder = Gio.File.new_for_path(imagePath);
        try {
            const folder = await dialog.select_folder(this._window, this._cancellable);
            const path = folder.get_path();
            // No path: a network location that isn't mounted.
            if (path && this._profile.id === id)
                this._change({ imagePath: path });
        } catch (error) {
            if (!this._cancellable.is_cancelled() &&
                !error.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                console.warn(`Unable to choose a folder: ${error}`);
        }
    }

    // Changing pictures -------------------------------------------------------

    _createIntervalCard() {
        const steps = [
            [10, _('Every 10 seconds')], [30, _('Every 30 seconds')],
            [60, _('Every minute')], [300, _('Every 5 minutes')],
            [900, _('Every 15 minutes')], [1800, _('Every 30 minutes')],
            [3600, _('Every hour')], [21600, _('Every 6 hours')],
            [86400, _('Every day')],
        ];
        const values = steps.map(([value]) => value);
        const label = new Gtk.Label({ css_classes: ['interval-label'] });
        const scale = this._createScale(0, steps.length - 1, 1);
        scale.set_round_digits(0);
        scale.adjustment.page_increment = 1;
        steps.forEach((_step, index) =>
            scale.add_mark(index, Gtk.PositionType.BOTTOM, null));
        scale.connect('value-changed', () => {
            this._change({ widgetTimeout: values[Math.round(scale.get_value())] });
        });
        this._updaters.push(({ widgetTimeout }) => {
            const index = values.indexOf(findClosest(values, widgetTimeout));
            scale.set_value(index);
            // Keep showing an interval from an older version as it is.
            if (values[index] === widgetTimeout)
                label.label = steps[index][1];
            else if (widgetTimeout < 120)
                label.label = _('Every %d seconds').format(widgetTimeout);
            else
                label.label = _('Every %d minutes').format(Math.round(widgetTimeout / 60));
        });
        const heading = new Gtk.Box({ spacing: 12 });
        heading.append(createHeading(_('New picture')));
        heading.append(label);
        scale.update_property([Gtk.AccessibleProperty.LABEL], [_('New picture')]);
        return createCard(heading, scale);
    }

    _createTransitionCard() {
        const speeds = [
            [0, _('Instant')], [300, _('Quick')], [700, _('Smooth')], [2000, _('Slow')],
        ];
        const values = speeds.map(([value]) => value);
        const choice = createChoice(
            speeds.map(([value, label]) => ({ value, label })),
            fadeDuration => {
                this._change({ fadeDuration });
                this._playTransition();
            }
        );
        choice.widget.set({ hexpand: true, valign: Gtk.Align.CENTER });
        this._updaters.push(({ fadeDuration }) =>
            choice.select(findClosest(values, fadeDuration)));

        this._transition = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE,
            overflow: Gtk.Overflow.HIDDEN,
            valign: Gtk.Align.CENTER,
            css_classes: ['strip-picture'],
        });
        this._transitionPictures = [0, 1].map(() => {
            const picture = new Gtk.Picture({ content_fit: Gtk.ContentFit.COVER });
            const box = new Gtk.Overlay({
                child: new Gtk.Box({ width_request: 84, height_request: 56 }),
            });
            box.add_overlay(picture);
            this._transition.add_child(box);
            return picture;
        });
        const row = new Gtk.Box({ spacing: 12 });
        row.append(this._transition);
        row.append(choice.widget);
        return createCard(createHeading(_('Transition')), row);
    }

    // Show the chosen speed: to the other picture, and back after a pause.
    _playTransition() {
        this._stopTransition();
        const duration = this._profile.fadeDuration;
        this._transition.transition_duration = duration;
        const [first, second] = this._transitionPictures.map(
            picture => picture.get_parent()
        );
        this._transition.visible_child = second;
        this._transitionId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, duration + TRANSITION_PAUSE_MS, () => {
                this._transitionId = 0;
                this._transition.visible_child = first;
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _stopTransition() {
        if (this._transitionId)
            GLib.Source.remove(this._transitionId);
        this._transitionId = 0;
    }

    _createSwitch(key, title, subtitle) {
        const row = new Adw.SwitchRow({ title, subtitle });
        row.connect('notify::active', () => this._change({ [key]: row.active }));
        this._updaters.push(profile => {
            row.active = profile[key];
        });
        return row;
    }
}
