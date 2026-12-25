// Shows a frame with its picture, shape and corners.
import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { roundedRectangle } from '../drawing.js';
import { findFirstPicture } from '../folderScanner.js';
import { getGeometry } from '../profiles.js';

const HEIGHT = 220;
const PADDING = 20;
const MAX_WIDTH = 560;
const LOAD_DELAY_MS = 250;

export class FramePreview {
    constructor(imageCache) {
        this._imageCache = imageCache;
        this._profile = null;
        this._image = null;
        this._imageKey = null;
        this._cancellable = null;
        this._loadId = 0;
        this.widget = new Gtk.DrawingArea({
            content_height: HEIGHT,
            hexpand: true,
            accessible_role: Gtk.AccessibleRole.PRESENTATION,
        });
        this.widget.set_draw_func((_area, cr, width, height) => {
            this._draw(cr, width, height);
            cr.$dispose();
        });
    }

    destroy() {
        this._cancellable?.cancel();
        if (this._loadId)
            GLib.Source.remove(this._loadId);
        this._loadId = 0;
    }

    update(profile) {
        if (this._profile?.imagePath !== profile.imagePath)
            this._image = null;
        this._profile = { ...profile };
        this.widget.queue_draw();
        // Load once the shape stays the same, as an image is made for each.
        const { width, height } = this._getSize();
        const key = JSON.stringify([profile.imagePath, profile.excluded, width, height]);
        if (key === this._imageKey)
            return;
        this._imageKey = key;
        this.destroy();
        this._loadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOAD_DELAY_MS, () => {
            this._loadId = 0;
            this._load(profile, width, height).catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    _getSize() {
        const { width, height } = getGeometry(this._profile);
        const scale = Math.min(MAX_WIDTH / width, (HEIGHT - 2 * PADDING) / height);
        return { width: Math.round(width * scale), height: Math.round(height * scale) };
    }

    async _load(profile, width, height) {
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        if (!profile.imagePath)
            return;
        try {
            const path = await findFirstPicture(profile, cancellable);
            if (!path)
                return;
            // Twice the size shown, to stay sharp on high resolution screens.
            const file = await this._imageCache.getImage(
                path, width * 2, height * 2, cancellable
            );
            if (cancellable.is_cancelled())
                return;
            this._image = GdkPixbuf.Pixbuf.new_from_file(file);
            this.widget.queue_draw();
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.warn(`No preview for ${profile.imagePath}: ${error}`);
        }
    }

    _draw(cr, areaWidth, areaHeight) {
        if (!this._profile)
            return;
        const { width, height } = this._getSize();
        const x = Math.round((areaWidth - width) / 2);
        const y = Math.round((areaHeight - height) / 2);
        const radius =
            this._profile.widgetCornerRadius / 100 * Math.min(width, height) / 2;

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
        if (!this._image)
            return;
        // Fill the frame until the image for a new shape is ready.
        const imageWidth = this._image.get_width();
        const imageHeight = this._image.get_height();
        const scale = Math.max(width / imageWidth, height / imageHeight);
        cr.translate(
            x + (width - imageWidth * scale) / 2, y + (height - imageHeight * scale) / 2
        );
        cr.scale(scale, scale);
        Gdk.cairo_set_source_pixbuf(cr, this._image, 0, 0);
        cr.paint();
    }
}
