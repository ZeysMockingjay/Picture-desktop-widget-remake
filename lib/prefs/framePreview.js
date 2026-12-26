// Shows a frame with its shape, light and changing pictures.
import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {
    edgePath, fillFrameGlow, OUTLINE_OPACITY, roundedRectangle, strokeFrameRim, WHITE,
} from '../drawing.js';
import { getGeometry } from '../profiles.js';

const HEIGHT = 260;
// Room for the shadow.
const PADDING = 13;
const MAX_WIDTH = 660;
const LOAD_DELAY_MS = 250;
// Much faster than on the desktop, to give an impression of the folder.
const CHANGE_INTERVAL_MS = 4000;

const createArea = draw => {
    const area = new Gtk.DrawingArea({
        content_height: HEIGHT,
        hexpand: true,
        can_target: false,
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    });
    area.set_draw_func((_area, cr, width, height) => {
        draw(cr, width, height);
        cr.$dispose();
    });
    return area;
};

export class FramePreview {
    constructor(imageCache) {
        this._imageCache = imageCache;
        this._profile = null;
        this._files = [];
        this._name = null;
        this._image = null;
        this._previousImage = null;
        // How far the picture has replaced the previous one, from 0 to 1.
        this._progress = 1;
        this._fadeId = 0;
        this._imageKey = null;
        this._cancellable = null;
        this._loadId = 0;
        this._light = null;

        this._pictureArea = createArea((...args) => this._draw(...args));
        this._lightArea = createArea((...args) => this._drawLight(...args));
        this.widget = new Gtk.Overlay({ child: this._pictureArea });
        this.widget.add_overlay(this._lightArea);
        this._changeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CHANGE_INTERVAL_MS, () => {
            this._showNext();
            return GLib.SOURCE_CONTINUE;
        });
    }

    destroy() {
        this._cancelLoading();
        this._stopFade();
        GLib.Source.remove(this._changeId);
    }

    /** Set the names of all files in the frame's folder. */
    setFiles(files) {
        this._files = files;
        if (this._profile)
            this._refresh();
    }

    update(profile) {
        if (this._profile?.imagePath !== profile.imagePath) {
            // The names of the files in the new folder follow.
            this._files = [];
            this._name = null;
            this._clearImage();
        }
        this._profile = { ...profile };
        this._pictureArea.queue_draw();
        this._lightArea.queue_draw();
        this._refresh();
    }

    /** Light the frame near a point in the window; null turns the light off. */
    setPointer(window, point) {
        const [ok, area] = this._lightArea.compute_bounds(window);
        const light = point && ok
            ? { x: point.x - area.get_x(), y: point.y - area.get_y() }
            : null;
        if (!light && !this._light)
            return;
        this._light = light;
        this._lightArea.queue_draw();
    }

    // Pictures ----------------------------------------------------------------

    _getNames() {
        const excluded = new Set(this._profile.excluded);
        return this._files.filter(name => !excluded.has(name));
    }

    // Make sure that the picture is one of the folder and has the right size.
    _refresh() {
        const names = this._getNames();
        if (!names.includes(this._name))
            this._name = names[0] ?? null;
        if (!this._name) {
            this._cancelLoading();
            this._clearImage();
            this._imageKey = null;
            return;
        }
        const { width, height } = this._getSize();
        const key = JSON.stringify([this._profile.imagePath, this._name, width, height]);
        if (key === this._imageKey)
            return;
        this._imageKey = key;
        this._cancelLoading();
        // Load once the shape stays the same, as an image is made for each.
        this._loadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOAD_DELAY_MS, () => {
            this._loadId = 0;
            this._load(this._name, width, height, false).catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    _showNext() {
        // Don't work for nothing, or in the middle of another change.
        if (!this.widget.get_mapped() || this.widget.get_root()?.suspended ||
            !this._profile || this._loadId || this._fadeId)
            return;
        const names = this._getNames();
        if (names.length < 2)
            return;
        this._cancelLoading();
        this._name = names[(names.indexOf(this._name) + 1) % names.length];
        const { width, height } = this._getSize();
        this._imageKey =
            JSON.stringify([this._profile.imagePath, this._name, width, height]);
        this._load(this._name, width, height, true).catch(logError);
    }

    _cancelLoading() {
        this._cancellable?.cancel();
        if (this._loadId)
            GLib.Source.remove(this._loadId);
        this._loadId = 0;
    }

    _clearImage() {
        this._stopFade();
        this._image = null;
        this._pictureArea.queue_draw();
    }

    _getSize() {
        const { width, height } = getGeometry(this._profile);
        const scale = Math.min(MAX_WIDTH / width, (HEIGHT - 2 * PADDING) / height);
        return { width: Math.round(width * scale), height: Math.round(height * scale) };
    }

    async _load(name, width, height, fade) {
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        try {
            // Twice the size shown, to stay sharp on high resolution screens.
            const file = await this._imageCache.getImage(
                `${this._profile.imagePath}/${name}`, width * 2, height * 2, cancellable
            );
            if (cancellable.is_cancelled())
                return;
            const image = GdkPixbuf.Pixbuf.new_from_file(file);
            this._stopFade();
            if (fade && this._image)
                this._startFade();
            this._image = image;
            this._pictureArea.queue_draw();
        } catch (error) {
            // The next change skips it.
            if (!cancellable.is_cancelled())
                console.warn(`No preview of ${name}: ${error}`);
        }
    }

    // Replace the picture as smoothly as on the desktop.
    _startFade() {
        const duration = this._profile.fadeDuration * 1000;
        if (duration === 0 || !this._pictureArea.get_settings().gtk_enable_animations)
            return;
        this._previousImage = this._image;
        this._progress = 0;
        let start = 0;
        this._fadeId = this._pictureArea.add_tick_callback((area, clock) => {
            start ||= clock.get_frame_time();
            this._progress = Math.min(1, (clock.get_frame_time() - start) / duration);
            area.queue_draw();
            if (this._progress < 1)
                return GLib.SOURCE_CONTINUE;
            this._fadeId = 0;
            this._previousImage = null;
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopFade() {
        if (this._fadeId)
            this._pictureArea.remove_tick_callback(this._fadeId);
        this._fadeId = 0;
        this._previousImage = null;
        this._progress = 1;
    }

    // Drawing -----------------------------------------------------------------

    _getShape(areaWidth, areaHeight) {
        const { width, height } = this._getSize();
        return {
            x: Math.round((areaWidth - width) / 2),
            y: Math.round((areaHeight - height) / 2),
            width,
            height,
            radius: this._profile.widgetCornerRadius / 100 * Math.min(width, height) / 2,
        };
    }

    _draw(cr, areaWidth, areaHeight) {
        if (!this._profile)
            return;
        const shape = this._getShape(areaWidth, areaHeight);
        const { x, y, width, height, radius } = shape;

        // Cairo can't blur, so layer a few faint shapes of growing size.
        for (let spread = 1; spread <= 10; spread += 1.5) {
            roundedRectangle(
                cr, x - spread, y - spread + 3,
                width + 2 * spread, height + 2 * spread, radius + spread
            );
            cr.setSourceRGBA(0, 0, 0, 0.035);
            cr.fill();
        }

        roundedRectangle(cr, x, y, width, height, radius);
        cr.clip();
        cr.setSourceRGBA(0.2, 0.2, 0.22, 1);
        cr.paint();
        if (this._previousImage)
            this._paintImage(cr, this._previousImage, shape, 1);
        if (this._image)
            this._paintImage(cr, this._image, shape, this._progress);
        cr.resetClip();
        if (this._profile.outline) {
            edgePath(cr, x, y, width, height, radius);
            cr.setSourceRGBA(...WHITE, OUTLINE_OPACITY);
            cr.stroke();
        }
    }

    // Fill the frame, also until the image for a new shape is ready.
    _paintImage(cr, image, { x, y, width, height }, alpha) {
        const imageWidth = image.get_width();
        const imageHeight = image.get_height();
        const scale = Math.max(width / imageWidth, height / imageHeight);
        cr.save();
        cr.translate(
            x + (width - imageWidth * scale) / 2, y + (height - imageHeight * scale) / 2
        );
        cr.scale(scale, scale);
        Gdk.cairo_set_source_pixbuf(cr, image, 0, 0);
        cr.paintWithAlpha(alpha);
        cr.restore();
    }

    // The same light as on the desktop.
    _drawLight(cr, areaWidth, areaHeight) {
        if (!this._light || !this._profile?.highlight)
            return;
        const { x, y, width, height, radius } = this._getShape(areaWidth, areaHeight);
        roundedRectangle(cr, x, y, width, height, radius);
        fillFrameGlow(cr, this._light, width, height);
        strokeFrameRim(cr, this._light, x, y, width, height, radius);
    }
}
