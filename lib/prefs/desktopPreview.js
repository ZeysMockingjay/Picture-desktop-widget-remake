// A small picture of the desktop in which frames can be moved and resized.
import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {
    contains, getRectangle, getShake, keepOnMonitor, moveRectangle, resizeProfile,
} from '../arrange.js';
import { roundedRectangle } from '../drawing.js';
import { scanFolder } from '../folderScanner.js';
import { getGeometry } from '../profiles.js';

const HEIGHT = 330;
const PADDING = 14;
const MONITOR_RADIUS = 10;
const HANDLE_RADIUS = 5;
const HANDLE_REACH = 11;
const SNAP_DISTANCE = 6;
const SHAKE_PIXELS = 1.1;
const LOAD_DELAY_MS = 250;

// Direction and pointer shape of the handles; corners first, as they matter more.
const HANDLES = [
    [-1, -1, 'nwse-resize'], [1, 1, 'nwse-resize'],
    [1, -1, 'nesw-resize'], [-1, 1, 'nesw-resize'],
    [-1, 0, 'ew-resize'], [1, 0, 'ew-resize'],
    [0, -1, 'ns-resize'], [0, 1, 'ns-resize'],
];

const parseColor = text => {
    const color = new Gdk.RGBA();
    return color.parse(text) ? color : new Gdk.RGBA({ red: 0.2, green: 0.2, blue: 0.25, alpha: 1 });
};

export class DesktopPreview {
    /**
     * @param {ImageCache} imageCache
     * @param {object} callbacks
     * @param {Function} callbacks.onSelect - called with the id of a clicked frame
     * @param {Function} callbacks.onChange - called with changed settings
     */
    constructor(imageCache, { onSelect, onChange }) {
        this._imageCache = imageCache;
        this._onSelect = onSelect;
        this._onChange = onChange;
        this._profiles = [];
        this._activeId = null;
        this._monitors = [];
        this._images = new Map();
        this._wallpaper = null;
        this._cancellable = new Gio.Cancellable();
        this._loadId = 0;
        this._drag = null;
        this._hovered = false;
        this._shake = { x: 0, y: 0 };
        this._tickId = 0;

        this.widget = new Gtk.DrawingArea({
            content_height: HEIGHT,
            hexpand: true,
            focusable: true,
            css_classes: ['card', 'desktop-preview'],
        });
        this.widget.set_draw_func((_area, cr) => {
            this._draw(cr);
            cr.$dispose();
        });
        this._addControllers();
    }

    destroy() {
        this._cancellable.cancel();
        if (this._loadId)
            GLib.Source.remove(this._loadId);
        this._loadId = 0;
        this._stopShaking();
    }

    setMonitors(monitors) {
        this._monitors = monitors;
        this._loadWallpaper().catch(logError);
        this.widget.queue_draw();
    }

    setFrames(profiles, activeId) {
        this._profiles = profiles;
        this._activeId = activeId;
        this.widget.queue_draw();
        this._queueLoad();
    }

    get _active() {
        return this._profiles.find(({ id }) => id === this._activeId);
    }

    // The selected frame is in front, even if hidden on the desktop.
    get _visibleProfiles() {
        const active = this._active;
        const others = this._profiles.filter(
            profile => profile !== active && profile.visible
        );
        return active ? [...others, active] : others;
    }

    // Where desktop pixels are in the widget.
    _getView() {
        const left = Math.min(...this._monitors.map(({ x }) => x));
        const top = Math.min(...this._monitors.map(({ y }) => y));
        const width = Math.max(...this._monitors.map(m => m.x + m.width)) - left;
        const height = Math.max(...this._monitors.map(m => m.y + m.height)) - top;
        const areaWidth = this.widget.get_width();
        const areaHeight = this.widget.get_height();
        const scale = Math.min(
            (areaWidth - 2 * PADDING) / width, (areaHeight - 2 * PADDING) / height
        );
        const offsetX = (areaWidth - width * scale) / 2 - left * scale;
        const offsetY = (areaHeight - height * scale) / 2 - top * scale;
        return {
            scale,
            toWidget: rect => ({
                x: offsetX + rect.x * scale,
                y: offsetY + rect.y * scale,
                width: rect.width * scale,
                height: rect.height * scale,
            }),
        };
    }

    // Pointer and keyboard ----------------------------------------------------

    _addControllers() {
        const drag = new Gtk.GestureDrag();
        drag.connect('drag-begin', (_gesture, x, y) => this._startDrag(x, y));
        drag.connect('drag-update', (gesture, x, y) => {
            if (!this._drag)
                return;
            // Otherwise the page would scroll on touchscreens.
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            this._moveDrag(x, y);
        });
        const end = () => {
            this._drag = null;
            this._updateShaking();
            this.widget.queue_draw();
        };
        drag.connect('drag-end', end);
        drag.connect('cancel', end);
        this.widget.add_controller(drag);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (_controller, x, y) => this._updateHover(x, y));
        motion.connect('leave', () => {
            this._hovered = false;
            this._updateShaking();
        });
        this.widget.add_controller(motion);

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_controller, key, _code, state) =>
            this._onKey(key, (state & Gdk.ModifierType.SHIFT_MASK) !== 0));
        this.widget.add_controller(keys);
    }

    _findTarget(x, y) {
        if (this._monitors.length === 0)
            return null;
        const { toWidget } = this._getView();
        const active = this._active;
        if (active) {
            const rect = toWidget(getRectangle(active));
            for (const [directionX, directionY, cursor] of HANDLES) {
                const handle = getHandlePosition(rect, directionX, directionY);
                // On small frames, leave room in the middle to move them.
                const reach = Math.min(HANDLE_REACH, rect.width / 3, rect.height / 3);
                if (Math.hypot(x - handle.x, y - handle.y) <= Math.max(5, reach))
                    return { profile: active, directionX, directionY, cursor };
            }
        }
        const profile = this._visibleProfiles.findLast(
            other => contains(toWidget(getRectangle(other)), x, y)
        );
        return profile ? { profile, cursor: 'grab' } : null;
    }

    _updateHover(x, y) {
        if (this._drag)
            return;
        const target = this._findTarget(x, y);
        this.widget.set_cursor_from_name(target?.cursor ?? null);
        this._hovered = target?.profile.id === this._activeId;
        this._updateShaking();
    }

    _startDrag(x, y) {
        this.widget.grab_focus();
        const target = this._findTarget(x, y);
        if (!target)
            return;
        if (target.profile.id !== this._activeId)
            this._onSelect(target.profile.id);
        this._drag = { ...target, start: { ...target.profile }, guides: null };
        if (!target.directionX && !target.directionY)
            this.widget.set_cursor_from_name('grabbing');
        this._updateShaking();
        this.widget.queue_draw();
    }

    _moveDrag(offsetX, offsetY) {
        const { scale } = this._getView();
        const { start, directionX = 0, directionY = 0 } = this._drag;
        const deltaX = offsetX / scale;
        const deltaY = offsetY / scale;
        if (directionX || directionY) {
            this._onChange(
                resizeProfile(start, directionX, directionY, deltaX, deltaY)
            );
            return;
        }
        const rect = getRectangle(start);
        const others = this._visibleProfiles
            .filter(({ id }) => id !== start.id)
            .map(getRectangle);
        const { x, y, guides } = moveRectangle(
            { ...rect, x: rect.x + deltaX, y: rect.y + deltaY },
            others, this._monitors, SNAP_DISTANCE / scale
        );
        this._drag.guides = guides;
        this._onChange({ widgetPositionX: x, widgetPositionY: y });
    }

    _onKey(key, large) {
        const active = this._active;
        const moves = {
            [Gdk.KEY_Left]: [-1, 0],
            [Gdk.KEY_Right]: [1, 0],
            [Gdk.KEY_Up]: [0, -1],
            [Gdk.KEY_Down]: [0, 1],
        };
        const step = large ? 50 : 5;
        if (!active)
            return false;
        if (moves[key]) {
            const [x, y] = moves[key];
            const rect = getRectangle(active);
            const position = keepOnMonitor(
                { ...rect, x: rect.x + x * step, y: rect.y + y * step }, this._monitors
            );
            this._onChange({ widgetPositionX: position.x, widgetPositionY: position.y });
            return true;
        }
        const grow = [Gdk.KEY_plus, Gdk.KEY_KP_Add, Gdk.KEY_equal].includes(key);
        const shrink = [Gdk.KEY_minus, Gdk.KEY_KP_Subtract].includes(key);
        if (!grow && !shrink)
            return false;
        const delta = grow ? step : -step;
        this._onChange(resizeProfile(active, 1, 1, delta, delta));
        return true;
    }

    // Shaking -----------------------------------------------------------------

    _updateShaking() {
        const animated = this.widget.get_settings().gtk_enable_animations;
        if (!this._hovered || this._drag || !animated) {
            this._stopShaking();
            return;
        }
        if (this._tickId)
            return;
        const start = GLib.get_monotonic_time();
        this._tickId = this.widget.add_tick_callback(() => {
            const seconds = (GLib.get_monotonic_time() - start) / 1000000;
            this._shake = getShake(seconds, 0, SHAKE_PIXELS);
            this.widget.queue_draw();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopShaking() {
        if (!this._tickId)
            return;
        this.widget.remove_tick_callback(this._tickId);
        this._tickId = 0;
        this._shake = { x: 0, y: 0 };
        this.widget.queue_draw();
    }

    // Images ------------------------------------------------------------------

    async _loadWallpaper() {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
        const dark = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' })
            .get_string('color-scheme') === 'prefer-dark';
        this._color = parseColor(settings.get_string('primary-color'));
        const uri = settings.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
        const path = uri ? Gio.File.new_for_uri(uri).get_path() : null;
        if (!path || settings.get_string('picture-options') === 'none')
            return;
        const { width, height } = this._monitors[0];
        try {
            const file = await this._imageCache.getImage(
                path, Math.round(2 * HEIGHT * width / height), 2 * HEIGHT, this._cancellable
            );
            this._wallpaper = GdkPixbuf.Pixbuf.new_from_file(file);
            this.widget.queue_draw();
        } catch (error) {
            // Not every wallpaper is a picture; the plain color is fine then.
            if (!this._cancellable.is_cancelled())
                console.debug(`No preview of the wallpaper: ${error}`);
        }
    }

    // Wait until a frame keeps its shape, then load images that fit it.
    _queueLoad() {
        if (this._loadId)
            GLib.Source.remove(this._loadId);
        this._loadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOAD_DELAY_MS, () => {
            this._loadId = 0;
            for (const profile of this._visibleProfiles)
                this._loadImage(profile).catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _loadImage({ id, imagePath, widgetAspectRatio }) {
        const ratio = Math.round(widgetAspectRatio * 50) / 50;
        const key = `${imagePath}|${ratio}`;
        const previous = this._images.get(id);
        if (previous?.key === key)
            return;
        const entry = {
            key,
            image: previous?.path === imagePath ? previous.image : null,
            path: imagePath,
        };
        this._images.set(id, entry);
        try {
            const { files } = imagePath
                ? await scanFolder(imagePath, this._cancellable, true)
                : { files: [] };
            if (files.length > 0) {
                const width = 400 * Math.sqrt(ratio);
                const file = await this._imageCache.getImage(
                    `${imagePath}/${files[0]}`,
                    Math.round(width), Math.round(width / ratio), this._cancellable
                );
                entry.image = GdkPixbuf.Pixbuf.new_from_file(file);
            }
        } catch (error) {
            if (!this._cancellable.is_cancelled())
                console.warn(`No preview for ${imagePath}: ${error}`);
        }
        if (!this._cancellable.is_cancelled())
            this.widget.queue_draw();
    }

    // Drawing -----------------------------------------------------------------

    _draw(cr) {
        if (this._monitors.length === 0)
            return;
        const { scale, toWidget } = this._getView();
        for (const monitor of this._monitors) {
            const rect = toWidget(monitor);
            roundedRectangle(cr, rect.x, rect.y, rect.width, rect.height, MONITOR_RADIUS);
            Gdk.cairo_set_source_rgba(cr, this._color ?? parseColor(''));
            cr.fillPreserve();
            cr.save();
            cr.clip();
            if (this._wallpaper)
                paintCover(cr, this._wallpaper, rect);
            cr.restore();
        }
        for (const profile of this._visibleProfiles)
            this._drawFrame(cr, profile, toWidget(getRectangle(profile)), scale);
        this._drawGuides(cr, toWidget);
    }

    _drawFrame(cr, profile, rect, scale) {
        const active = profile.id === this._activeId;
        const radius = getGeometry(profile).radius * scale;
        const lifted = active && (this._hovered || this._drag);
        cr.save();
        if (active)
            cr.translate(this._shake.x, this._shake.y);
        if (lifted)
            drawShadow(cr, rect, radius);

        cr.save();
        roundedRectangle(cr, rect.x, rect.y, rect.width, rect.height, radius);
        cr.clip();
        if (!profile.visible)
            cr.pushGroup();
        cr.setSourceRGBA(0.1, 0.1, 0.12, 1);
        cr.paint();
        const image = this._images.get(profile.id)?.image;
        if (image)
            paintCover(cr, image, rect);
        if (!profile.visible) {
            cr.popGroupToSource();
            cr.paintWithAlpha(0.4);
        }
        cr.restore();

        if (active)
            this._drawSelection(cr, rect, radius);
        cr.restore();
    }

    _drawSelection(cr, rect, radius) {
        const [found, accent] =
            this.widget.get_style_context().lookup_color('accent_bg_color');
        const setAccent = () => {
            if (found)
                Gdk.cairo_set_source_rgba(cr, accent);
            else
                cr.setSourceRGBA(0.21, 0.52, 0.89, 1);
        };
        roundedRectangle(cr, rect.x, rect.y, rect.width, rect.height, radius);
        cr.setLineWidth(4);
        cr.setSourceRGBA(1, 1, 1, 0.9);
        cr.strokePreserve();
        cr.setLineWidth(2);
        setAccent();
        cr.stroke();

        const small = Math.min(rect.width, rect.height) < 44;
        for (const [directionX, directionY] of HANDLES) {
            if (small && (!directionX || !directionY))
                continue;
            const { x, y } = getHandlePosition(rect, directionX, directionY);
            cr.newPath();
            cr.arc(x, y, HANDLE_RADIUS, 0, 2 * Math.PI);
            cr.setSourceRGBA(1, 1, 1, 1);
            cr.fillPreserve();
            cr.setLineWidth(1.5);
            setAccent();
            cr.stroke();
        }
    }

    _drawGuides(cr, toWidget) {
        const { x, y } = this._drag?.guides ?? {};
        cr.setLineWidth(1);
        cr.setSourceRGBA(1, 1, 1, 0.85);
        cr.setDash([4, 3], 0);
        const area = toWidget({ x: x ?? 0, y: y ?? 0, width: 0, height: 0 });
        for (const monitor of this._monitors.map(toWidget)) {
            if (typeof x === 'number' &&
                area.x >= monitor.x && area.x <= monitor.x + monitor.width) {
                cr.moveTo(area.x, monitor.y);
                cr.lineTo(area.x, monitor.y + monitor.height);
            }
            if (typeof y === 'number' &&
                area.y >= monitor.y && area.y <= monitor.y + monitor.height) {
                cr.moveTo(monitor.x, area.y);
                cr.lineTo(monitor.x + monitor.width, area.y);
            }
        }
        cr.stroke();
    }
}

function getHandlePosition(rect, directionX, directionY) {
    return {
        x: rect.x + rect.width * (directionX + 1) / 2,
        y: rect.y + rect.height * (directionY + 1) / 2,
    };
}

// Fill a rectangle with an image, cutting off what doesn't fit.
function paintCover(cr, image, rect) {
    const width = image.get_width();
    const height = image.get_height();
    const scale = Math.max(rect.width / width, rect.height / height);
    cr.save();
    cr.rectangle(rect.x, rect.y, rect.width, rect.height);
    cr.clip();
    cr.translate(
        rect.x + (rect.width - width * scale) / 2,
        rect.y + (rect.height - height * scale) / 2
    );
    cr.scale(scale, scale);
    Gdk.cairo_set_source_pixbuf(cr, image, 0, 0);
    cr.paint();
    cr.restore();
}

// Cairo can't blur, so layer a few faint shapes of growing size.
function drawShadow(cr, rect, radius) {
    for (let spread = 1; spread <= 10; spread += 1.5) {
        roundedRectangle(
            cr, rect.x - spread, rect.y - spread + 4,
            rect.width + 2 * spread, rect.height + 2 * spread, radius + spread
        );
        cr.setSourceRGBA(0, 0, 0, 0.09);
        cr.fill();
    }
}
