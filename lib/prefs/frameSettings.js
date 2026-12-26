// The page with the settings of one frame.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { findArea, getRectangle, keepInside } from '../arrange.js';
import { findStyle, HIGHLIGHT_KEYS, STYLES } from '../highlight.js';
import { isVideo } from '../mediaTypes.js';
import { createProfile, LIMITS } from '../profiles.js';
import {
    createChoice, createLineDrawing, createShapeDrawing, findClosest,
} from './choices.js';
import { FramePreview } from './framePreview.js';
import { createNameField } from './nameField.js';
import { PictureBrowser } from './pictureBrowser.js';
import { createSecondsField } from './secondsField.js';
import { createShellProxy, getMonitors, getWindowId } from './shellProxy.js';
import { createActionButton, createColumn, ignoreWheel } from './widgets.js';

// Shapes that differ less than this look the same.
const RATIO_TOLERANCE = 0.02;
const TRANSITION_PAUSE_MS = 400;
// Percent between the steps of the corners slider.
const CORNER_STEP = 10;
// All but the name, the folder and the place on the desktop.
const RESET_KEYS = [
    'widgetCornerRadius', ...HIGHLIGHT_KEYS, 'widgetTimeout', 'fadeDuration',
    'videoSound', 'videoVolume', 'videoSpeed', 'videoRepeat', 'videoPauseCovered',
];

Gio._promisify(Gtk.FileDialog.prototype, 'select_folder', 'select_folder_finish');

function createCard(...children) {
    // Preferences groups only show this kind of row on a card.
    const row = new Adw.PreferencesRow({ activatable: false, focusable: false });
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

function createGroup(title, ...rows) {
    const group = new Adw.PreferencesGroup({ title });
    rows.forEach(row => group.add(row));
    return group;
}

/** Seconds in larger units, such as "1 min 30 s"; nothing below a minute. */
function formatDuration(seconds) {
    if (seconds < 60)
        return '';
    return [
        [Math.floor(seconds / 86400), _('%d d')],
        [Math.floor(seconds / 3600) % 24, _('%d h')],
        [Math.floor(seconds / 60) % 60, _('%d min')],
        [Math.round(seconds % 60), _('%d s')],
    ].filter(([count]) => count > 0)
        .map(([count, unit]) => unit.format(count))
        .join(' ');
}

/** Let a slider stop at multiples of a step; other values can still be set. */
function snapToSteps(scale, step) {
    scale.connect('change-value', (_scale, scroll, value) => {
        // From a value in between, a key goes to the next step and not past it.
        const forward = value > scale.get_value();
        const round = scroll === Gtk.ScrollType.JUMP
            ? Math.round
            : steps => forward ? Math.floor(steps + 0.001) : Math.ceil(steps - 0.001);
        scale.set_value(round(value / step) * step);
        return true;
    });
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
     * @param {Function} callbacks.onDelete
     * @param {Function} callbacks.onChange - called with changed settings
     * @param {Function} callbacks.onReset - called with the default settings
     * @param {Function} callbacks.getLook - returns the highlight of new frames
     * @param {Function} callbacks.onShare - called to use the highlight for all frames
     */
    constructor(window, imageCache, callbacks) {
        this._window = window;
        this._callbacks = callbacks;
        this._profile = null;
        this._updating = false;
        // Functions that show the frame's settings in the controls.
        this._updaters = [];
        this._transitionId = 0;
        // Null while they are being looked up.
        this._files = null;
        this._isFolderMissing = false;
        // The line on the small pictures of this page.
        this._lineStyle = new Gtk.CssProvider();
        Gtk.StyleContext.add_provider_for_display(
            window.get_display(), this._lineStyle, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        );
        this._cancellable = new Gio.Cancellable();
        this._shell = createShellProxy(this._cancellable);

        this._preview = new FramePreview(imageCache);
        this._browser = new PictureBrowser(imageCache, {
            onUpdated: (files, missing) => this._showFolder(files, missing),
            onTexture: texture => this._addTransitionPicture(texture),
            onChanged: excluded => this._change({ excluded }),
        });
        this.widget = this._createPage();
    }

    destroy() {
        this._cancellable.cancel();
        this._preview.destroy();
        this._browser.destroy();
        this._stopTransition();
        Gtk.StyleContext.remove_provider_for_display(
            this._window.get_display(), this._lineStyle
        );
    }

    /**
     * @param {object} profile
     * @param {object[]} others - settings of all other frames
     */
    show(profile, others) {
        if (this._profile?.id !== profile.id)
            this._scrolled.vadjustment.value = 0;
        this._profile = profile;
        this._updating = true;
        this._updaters.forEach(update => update(profile));
        this._updating = false;
        this._deleteButton.sensitive = others.length > 0;
        this._shareRow.visible = others.length > 0;
        this._shareButton.sensitive = others.some(
            other => HIGHLIGHT_KEYS.some(key => other[key] !== profile[key])
        );
        this._preview.update(profile);
    }

    /** Light the preview near a point in the window; null turns it off. */
    setPointer(point) {
        this._preview.setPointer(this._window, point);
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
            margin_top: 6,
            margin_bottom: 24,
        });
        const addGroup = (title, ...rows) => {
            const group = createGroup(title, ...rows);
            groups.append(group);
            return group;
        };
        addGroup('', this._createPreviewCard());
        groups.append(this._createLook());
        addGroup(_('Pictures'), this._createFolderRow(), this._createBrowserRow());
        this._videoGroup = addGroup(_('Videos'), ...this._createVideoRows());
        this._videoGroup.visible = false;
        addGroup(_('Slideshow'),
            this._createIntervalCard(), this._createTransitionCard());
        addGroup(_('On the desktop'),
            this._createSwitch('visible', _('Show this frame'),
                _('Turn off to hide it without losing its settings')));
        groups.append(this._createFooter());

        this._scrolled = new Gtk.ScrolledWindow({
            child: createColumn(groups),
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        const page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
        page.append(createColumn(this._createHeader()));
        page.append(this._scrolled);
        this._updaters.push(({ lineWidth, lineStrength }) => {
            this._lineStyle.load_from_string(`.strip-picture {
                outline: ${lineWidth}px solid alpha(white, ${lineStrength / 100});
                outline-offset: -${lineWidth}px;
            }`);
        });
        return page;
    }

    // Two tabs, so that the preview above is in view while changing them.
    _createLook() {
        const stack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE,
            vhomogeneous: false,
            interpolate_size: true,
        });
        stack.add_titled(createGroup(
            '', this._createShapeCard(), this._createCornersCard()
        ), 'shape', _('Shape'));
        stack.add_titled(createGroup(
            '', this._createLineCard(),
            this._createSwitch('highlight', _('Light up near the pointer'),
                _('The edge gets brighter where the pointer is')),
            this._createGlowSwitch(), this._createLightCard(), this._createShareRow()
        ), 'highlight', _('Highlight'));

        const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
        box.append(new Gtk.StackSwitcher({ stack, halign: Gtk.Align.CENTER }));
        box.append(stack);
        return box;
    }

    _createFooter() {
        const reset = createActionButton(
            _('Reset to defaults'), 'edit-undo-symbolic', () => {
                const defaults = createProfile(this._callbacks.getLook());
                this._callbacks.onReset(
                    Object.fromEntries(RESET_KEYS.map(key => [key, defaults[key]]))
                );
            }
        );
        this._deleteButton = createActionButton(
            _('Delete this frame'), 'user-trash-symbolic',
            () => this._callbacks.onDelete(), ['destructive-action']
        );
        const box = new Gtk.Box({ spacing: 12, halign: Gtk.Align.CENTER });
        box.append(reset);
        box.append(this._deleteButton);
        return box;
    }

    _createHeader() {
        const back = new Gtk.Button({
            icon_name: 'go-previous-symbolic',
            tooltip_text: _('Back to your frames'),
            valign: Gtk.Align.CENTER,
            css_classes: ['frame-round-button'],
        });
        back.connect('clicked', () => this._callbacks.onBack());

        const name = createNameField(text => this._change({ name: text }));
        this._updaters.push(profile => name.setName(profile.name));
        return new Gtk.CenterBox({ start_widget: back, center_widget: name.widget });
    }

    // Position and shape ------------------------------------------------------

    _createPreviewCard() {
        const edit = createActionButton(
            _('Move and resize on the desktop'), 'view-fullscreen-symbolic',
            () => this._startEditing(), ['suggested-action']
        );
        edit.halign = Gtk.Align.CENTER;
        this._updaters.push(({ visible }) => {
            edit.sensitive = visible;
            edit.tooltip_text = visible ? null : _('This frame is hidden');
        });
        return createCard(this._preview.widget, edit);
    }

    _startEditing() {
        const id = [...getWindowId(this._window), this._profile.id];
        this._shell.StartEditingRemote(...id, (_result, error) => {
            if (!error || this._cancellable.is_cancelled())
                return;
            console.warn(`Unable to edit frames on the desktop: ${error}`);
            this._window.add_toast(new Adw.Toast({
                title: _('Turn on the extension to edit frames on the desktop'),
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
        })), ratio => this._changeShape(ratio).catch(logError));
        this._updaters.push(({ widgetAspectRatio }) => {
            const shape = shapes.find(
                ([ratio]) => Math.abs(ratio / widgetAspectRatio - 1) < RATIO_TOLERANCE
            );
            choice.select(shape?.[0]);
        });
        return createCard(choice.widget);
    }

    // Wider or taller, a frame could stick out of the screen.
    async _changeShape(widgetAspectRatio) {
        const rect = getRectangle({ ...this._profile, widgetAspectRatio });
        const monitors = await getMonitors(this._shell);
        if (this._cancellable.is_cancelled())
            return;
        const { x, y } = keepInside(rect, monitors[findArea(rect, monitors)]);
        this._change({ widgetAspectRatio, widgetPositionX: x, widgetPositionY: y });
    }

    _createCornersCard() {
        const scale = this._createScale(0, 100, CORNER_STEP);
        const standard = createProfile().widgetCornerRadius;
        for (let value = 0; value <= 100; value += CORNER_STEP) {
            scale.add_mark(value, Gtk.PositionType.TOP,
                value === standard ? _('Default') : null);
        }
        snapToSteps(scale, CORNER_STEP);
        scale.connect('value-changed', () =>
            this._change({ widgetCornerRadius: Math.round(scale.get_value()) }));
        this._updaters.push(({ widgetCornerRadius }) =>
            scale.set_value(widgetCornerRadius));
        const createEnd = label => new Gtk.Label({ label, css_classes: ['dim-label'] });
        const heading = new Gtk.CenterBox({
            start_widget: createEnd(_('Square')),
            center_widget: new Gtk.Label({ label: _('Corners') }),
            end_widget: createEnd(_('Rounded')),
        });
        return this._createScaleCard(
            _('Corners'), scale, createShapeDrawing(1, 0), createShapeDrawing(1, 1), heading
        );
    }

    // Highlight ---------------------------------------------------------------

    _createLineCard() {
        const choice = createChoice([
            ['none', _('None')], ['soft', _('Soft')], ['fine', _('Fine')],
        ].map(([value, label]) => ({
            value, label, child: createLineDrawing(STYLES[value]),
        })), style => this._change(STYLES[style]));
        this._updaters.push(profile => choice.select(findStyle(profile)));
        const sliders = this._createSliders([
            ['lineWidth', _('Thickness'), _('%d px')],
            ['lineStrength', _('Strength'), _('%d %%')],
        ]);
        sliders.margin_top = 6;
        return createCard(choice.widget, sliders);
    }

    _createLightCard() {
        const card = createCard(this._createSliders([
            ['lightStrength', _('Strength of the light'), _('%d %%')],
            ['lightSize', _('Size of the light'), _('%d %%')],
        ]));
        this._updaters.push(({ highlight }) => {
            card.visible = highlight;
        });
        return card;
    }

    _createGlowSwitch() {
        const row = this._createSwitch('glow', _('Round glow on the picture'),
            _('A soft circle of light that follows the pointer'));
        this._updaters.push(({ highlight }) => {
            row.visible = highlight;
        });
        return row;
    }

    // Next to each other, with their values.
    _createSliders(sliders) {
        const row = new Gtk.Box({ spacing: 24, homogeneous: true });
        for (const [key, label, format] of sliders) {
            const scale = this._createScale(...LIMITS[key], 1);
            scale.update_property([Gtk.AccessibleProperty.LABEL], [label]);
            scale.connect('value-changed', () =>
                this._change({ [key]: Math.round(scale.get_value()) }));
            const value = new Gtk.Label({ css_classes: ['dim-label', 'numeric'] });
            this._updaters.push(profile => {
                scale.set_value(profile[key]);
                value.label = format.format(profile[key]);
            });
            const heading = new Gtk.Box({ spacing: 12 });
            heading.append(createHeading(label));
            heading.append(value);
            const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2 });
            box.append(heading);
            box.append(scale);
            row.append(box);
        }
        return row;
    }

    _createShareRow() {
        this._shareButton = new Gtk.Button({
            label: _('Use for all frames'),
            valign: Gtk.Align.CENTER,
            css_classes: ['frame-action-button'],
        });
        this._shareButton.connect('clicked', () => this._callbacks.onShare());
        this._shareRow = new Adw.ActionRow({ title: _('Same highlight everywhere') });
        this._shareRow.add_suffix(this._shareButton);
        return this._shareRow;
    }

    _createScale(lower, upper, step) {
        const scale = new Gtk.Scale({
            adjustment: new Gtk.Adjustment({
                lower, upper, step_increment: step, page_increment: step * 2,
            }),
            hexpand: true,
            valign: Gtk.Align.CENTER,
        });
        ignoreWheel(scale);
        return scale;
    }

    _createScaleCard(label, scale, start, end, heading = createHeading(label)) {
        scale.update_property([Gtk.AccessibleProperty.LABEL], [label]);
        const box = new Gtk.Box({ spacing: 6 });
        box.append(start);
        box.append(scale);
        box.append(end);
        return createCard(heading, box);
    }

    // Pictures ----------------------------------------------------------------

    _createFolderRow() {
        const row = new Adw.ActionRow({ use_markup: false, subtitle_lines: 1 });
        row.add_prefix(new Gtk.Image({ icon_name: 'folder-pictures-symbolic' }));
        this._openButton = new Gtk.Button({
            icon_name: 'adw-external-link-symbolic',
            tooltip_text: _('Open this folder to add or remove pictures'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat', 'frame-round-button'],
        });
        this._openButton.connect('clicked', () => {
            const file = Gio.File.new_for_path(this._profile.imagePath);
            new Gtk.FileLauncher({ file }).launch(this._window, null, null);
        });
        row.add_suffix(this._openButton);
        const button = createActionButton(
            _('Choose Folder'), 'folder-open-symbolic', () => this._chooseFolder()
        );
        button.valign = Gtk.Align.CENTER;
        row.add_suffix(button);
        this._folderRow = row;
        this._updaters.push(profile => {
            row.title = profile.imagePath
                ? GLib.path_get_basename(profile.imagePath)
                : _('No folder chosen');
            row.tooltip_text = profile.imagePath;
            this._browser.show(profile);
            row.subtitle = this._describeFolder();
        });
        return row;
    }

    _createBrowserRow() {
        this._browserRow = new Adw.PreferencesRow({
            child: this._browser.widget,
            activatable: false,
            focusable: false,
            visible: false,
        });
        return this._browserRow;
    }

    _showFolder(files, missing) {
        this._files = files;
        this._isFolderMissing = missing;
        this._preview.setFiles(files ?? []);
        this._openButton.visible = files !== null && !missing && !!this._profile.imagePath;
        this._browserRow.visible = files?.length > 0;
        this._videoGroup.visible = files?.some(isVideo) ?? false;
        if (!files?.length) {
            this._transitionPictures.forEach(picture => {
                picture.paintable = null;
            });
        }
        this._folderRow.subtitle = this._describeFolder();
    }

    _describeFolder() {
        if (!this._profile.imagePath)
            return _('Choose a folder with pictures or videos');
        if (!this._files)
            return _('Looking for pictures…');
        if (this._isFolderMissing)
            return _('This folder can’t be found');
        const total = this._files.length;
        const excluded = new Set(this._profile.excluded);
        const shown = this._files.filter(name => !excluded.has(name)).length;
        if (total === 0)
            return _('There are no pictures or videos in this folder');
        if (shown < total)
            return _('%d of %d shown').format(shown, total);
        return total === 1 ? _('1 file') : _('%d files, all shown').format(total);
    }

    // The first two previews also demonstrate the transition.
    _addTransitionPicture(texture) {
        const [first, second] = this._transitionPictures;
        if (!first.paintable)
            first.paintable = second.paintable = texture;
        else if (second.paintable === first.paintable)
            second.paintable = texture;
    }

    async _chooseFolder() {
        const { id, imagePath } = this._profile;
        const dialog = new Gtk.FileDialog({ title: _('Choose a folder with pictures') });
        const start = imagePath ||
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
        if (start)
            dialog.initial_folder = Gio.File.new_for_path(start);
        try {
            const folder = await dialog.select_folder(this._window, this._cancellable);
            const path = folder.get_path();
            // No path: a network location that isn't mounted.
            if (path && this._profile.id === id)
                this._change({ imagePath: path, excluded: [] });
        } catch (error) {
            if (!this._cancellable.is_cancelled() &&
                !error.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                console.warn(`Unable to choose a folder: ${error}`);
        }
    }

    // Videos ------------------------------------------------------------------

    _createVideoRows() {
        const volume = this._createScale(0, 100, 5);
        volume.connect('value-changed', () =>
            this._change({ videoVolume: Math.round(volume.get_value()) }));
        const volumeCard = this._createScaleCard(
            _('Volume'), volume,
            new Gtk.Image({ icon_name: 'audio-volume-low-symbolic' }),
            new Gtk.Image({ icon_name: 'audio-volume-high-symbolic' })
        );
        this._updaters.push(({ videoSound, videoVolume }) => {
            volume.set_value(videoVolume);
            volumeCard.visible = videoSound;
        });
        return [
            this._createSwitch('videoSound', _('Play sound'),
                _('Turn off to mute the videos in this frame')),
            volumeCard,
            this._createChoiceCard(_('Speed'), 'videoSpeed', [
                [0.5, _('Half')], [1, _('Normal')], [1.5, _('1.5×')], [2, _('Double')],
            ]),
            this._createChoiceCard(_('When a video ends'), 'videoRepeat', [
                [true, _('Play it again')], [false, _('Show the next picture')],
            ]),
            this._createSwitch('videoPauseCovered', _('Pause behind windows'),
                _('Saves power while a window hides the whole frame')),
        ];
    }

    _createChoiceCard(title, key, options) {
        const choice = createChoice(
            options.map(([value, label]) => ({ value, label })),
            value => this._change({ [key]: value })
        );
        this._updaters.push(profile => choice.select(profile[key]));
        return createCard(createHeading(title), choice.widget);
    }

    // Changing pictures -------------------------------------------------------

    _createIntervalCard() {
        const values = [5, 10, 30, 60, 300, 900, 1800, 3600, 21600, 86400];
        const change = widgetTimeout => this._change({ widgetTimeout });
        const scale = this._createScale(0, values.length - 1, 1);
        snapToSteps(scale, 1);
        values.forEach((_value, index) =>
            scale.add_mark(index, Gtk.PositionType.BOTTOM, null));
        scale.connect('value-changed', () =>
            change(values[Math.round(scale.get_value())]));

        const duration = new Gtk.Label({ css_classes: ['dim-label'] });
        const field = createSecondsField(LIMITS.widgetTimeout, change);
        this._updaters.push(({ widgetTimeout }) => {
            // Other values than those of the slider are between its marks.
            const next = Math.max(1, values.findIndex(value => value >= widgetTimeout));
            const start = values[next - 1];
            scale.set_value(next - 1 +
                Math.log(widgetTimeout / start) / Math.log(values[next] / start));
            field.setSeconds(widgetTimeout);
            duration.label = formatDuration(widgetTimeout);
            duration.visible = duration.label !== '';
        });

        const label = _('Show each picture for');
        for (const widget of [scale, field.widget])
            widget.update_property([Gtk.AccessibleProperty.LABEL], [label]);
        const heading = new Gtk.Box({ spacing: 10 });
        heading.append(createHeading(label));
        heading.append(duration);
        heading.append(field.widget);
        heading.append(new Gtk.Label({ label: _('seconds') }));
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
