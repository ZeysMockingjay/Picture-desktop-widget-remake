import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { Spinner } from 'resource:///org/gnome/shell/ui/animation.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { roundedRectangle } from './drawing.js';
import { ImageFolder } from './imageFolder.js';
import { getGeometry } from './profiles.js';
import { prefersReducedMotion, RimLight } from './rimLight.js';

const FADE_MS = 500;
const MIN_CHANGE_DELAY_SECONDS = 5;
// Images in a row that may fail to load before waiting for the next change.
const MAX_QUICK_RETRIES = 5;
// Wait for a size to settle before preparing the image for it.
const RESIZE_DELAY_MS = 300;
const MAX_IMAGE_SIZE = 4096;

function fade(actor, opacity, duration, onComplete) {
    actor.ease({
        opacity,
        duration,
        mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
        onComplete,
    });
}

// Drawn with Cairo rather than as a CSS background, because the shell keeps
// every CSS background image in memory for good.
function createImageLayer(cachedPath, getRadius) {
    const surface = Cairo.ImageSurface.createFromPNG(cachedPath);
    const imageWidth = surface.getWidth();
    const imageHeight = surface.getHeight();
    const layer = new St.DrawingArea({ opacity: 0 });
    layer.connect('repaint', () => {
        const cr = layer.get_context();
        const [width, height] = layer.get_surface_size();
        const scale = Math.max(width / imageWidth, height / imageHeight);
        roundedRectangle(cr, 0, 0, width, height, getRadius());
        cr.clip();
        cr.translate(
            (width - imageWidth * scale) / 2,
            (height - imageHeight * scale) / 2
        );
        cr.scale(scale, scale);
        cr.setSourceSurface(surface, 0, 0);
        cr.paint();
        cr.$dispose();
    });
    // Free the pixels right away instead of at some later garbage collection.
    layer.connect('destroy', () => surface.finish());
    return layer;
}

/** One image frame on the desktop. */
export class Frame {
    /**
     * @param {object} profile - settings, see profiles.js
     * @param {ImageCache} imageCache
     * @param {Function} getReservedPaths - images shown by the other frames
     */
    constructor(profile, imageCache, getReservedPaths) {
        this._imageCache = imageCache;
        this._getReservedPaths = getReservedPaths;
        this._profile = null;
        this._folder = null;
        this._fileName = null;
        this._changedAt = 0;
        this._failures = 0;
        this._changeId = 0;
        this._resizeId = 0;
        this._loading = null;
        this._placeholder = null;
        this._shadow = null;
        // Image layers; the last one is current, earlier ones are fading out.
        this._layers = [];

        this.actor = new St.Widget({ visible: false, opacity: 0 });
        // Moved to a monitor with another scale.
        this.actor.connect('resource-scale-changed', () => this._queueResize());
        this._rimLight = new RimLight();
        this.actor.add_child(this._rimLight.actor);
        this.update(profile);
    }

    destroy() {
        this._stop();
        this.actor.destroy();
    }

    fadeOutAndDestroy(onDestroyed) {
        this._stop();
        fade(this.actor, 0, this.actor.visible ? FADE_MS : 0, () => {
            this.actor.destroy();
            onDestroyed();
        });
    }

    get currentPath() {
        return this._folder && this._fileName
            ? `${this._folder.path}/${this._fileName}`
            : null;
    }

    /** Where the frame is on the desktop. */
    get rectangle() {
        const { x, y, width, height } = this.actor;
        return { x, y, width, height };
    }

    /** Cast a shadow, to show that the frame can be moved. */
    setLifted(lifted) {
        this._shadow?.destroy();
        this._shadow = null;
        if (!lifted)
            return;
        const { width, height, radius } = getGeometry(this._profile);
        this._shadow = new St.Widget({
            width,
            height,
            style: `border-radius: ${radius}px; background-color: rgba(0, 0, 0, 0.3);` +
                'box-shadow: 0 8px 24px 2px rgba(0, 0, 0, 0.55);',
        });
        this.actor.insert_child_at_index(this._shadow, 0);
    }

    /** Images that other frames should not show right now. */
    get shownPaths() {
        return [this.currentPath, ...this._layers.map(layer => layer.imagePath)];
    }

    setPointer(x, y) {
        this._rimLight.setPointer(x, y);
    }

    update(profile) {
        const previous = this._profile;
        const changed = (...keys) =>
            !previous || keys.some(key => previous[key] !== profile[key]);
        this._profile = profile;

        const folderChanged = changed('imagePath');
        const visibilityChanged = changed('visible');
        const shapeChanged =
            changed('widgetSize', 'widgetAspectRatio', 'widgetCornerRadius');

        this.actor.set_position(profile.widgetPositionX, profile.widgetPositionY);
        if (shapeChanged)
            this._applyShape();
        if (changed('highlight'))
            this._rimLight.actor.visible = profile.highlight;
        if (folderChanged) {
            this._fileName = null;
            this._failures = 0;
            this._clearContent();
        }
        if (folderChanged || visibilityChanged)
            this._openFolder();
        if (visibilityChanged)
            this._applyVisibility();
        if (folderChanged || visibilityChanged)
            this._refresh();
        else if (shapeChanged)
            this._queueResize();
        if (visibilityChanged || changed('widgetTimeout'))
            this._scheduleChange();
    }

    /** Show another random image, not the same again if there are others. */
    nextImage() {
        const reserved = this._getReservedPaths();
        const { files, path } = this._folder;
        const available = files.filter(name => !reserved.has(`${path}/${name}`));
        const others = available.filter(name => name !== this._fileName);
        const candidates = others.length > 0 ? others : available;

        this._changedAt = GLib.get_monotonic_time();
        this._fileName =
            candidates[Math.floor(Math.random() * candidates.length)] ?? null;
        this._scheduleChange();
        if (this._fileName) {
            this._loadImage().catch(logError);
        } else {
            this._showMessage(
                _('All images in this folder are currently shown in other frames')
            );
        }
    }

    _stop() {
        this._loading?.cancellable.cancel();
        this._loading = null;
        this._folder?.destroy();
        this._folder = null;
        if (this._changeId)
            GLib.Source.remove(this._changeId);
        this._changeId = 0;
        if (this._resizeId)
            GLib.Source.remove(this._resizeId);
        this._resizeId = 0;
    }

    // Hidden frames don't scan or watch their folder.
    _openFolder() {
        this._folder?.destroy();
        this._folder = this._profile.visible && this._profile.imagePath
            ? new ImageFolder(this._profile.imagePath, () => this._refresh())
            : null;
    }

    _applyVisibility() {
        if (this._profile.visible) {
            this.actor.show();
            fade(this.actor, 255, FADE_MS);
        } else if (this.actor.visible) {
            this._loading?.cancellable.cancel();
            this._loading = null;
            fade(this.actor, 0, FADE_MS, () => {
                this.actor.hide();
                this._clearContent();
            });
        }
    }

    _applyShape() {
        const { width, height, radius } = getGeometry(this._profile);
        this.actor.set_size(width, height);
        this._rimLight.setGeometry(width, height, radius);
        for (const layer of this._layers) {
            layer.set_size(width, height);
            layer.queue_repaint();
        }
    }

    _scheduleChange(delay = this._profile.widgetTimeout) {
        if (this._changeId)
            GLib.Source.remove(this._changeId);
        this._changeId = 0;
        if (!this._profile.visible)
            return;

        const elapsed = (GLib.get_monotonic_time() - this._changedAt) / 1000000;
        this._changeId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            Math.max(
                MIN_CHANGE_DELAY_SECONDS,
                Math.round(delay - elapsed)
            ),
            () => {
                this._changeId = 0;
                if (this._folder?.files?.length > 0)
                    this.nextImage();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    // Show what fits the current settings and folder, keeping a valid image.
    _refresh() {
        if (!this._profile.visible)
            return;
        const { files, missing } = this._folder ?? {};
        if (!this._folder) {
            this._showMessage(_('Add a path\nto folder with images'));
        } else if (missing) {
            this._showMessage(_('Folder not found'));
        } else if (!files) {
            this._showSpinner();
        } else if (files.length === 0) {
            this._showMessage(_('No images found in this folder'));
        } else if (files.includes(this._fileName) &&
                   !this._getReservedPaths().has(this.currentPath)) {
            this._loadImage().catch(logError);
        } else {
            this.nextImage();
        }
    }

    async _loadImage() {
        const path = this.currentPath;
        const { width, height } = this._getImageSize();
        const key = `${path}|${width}x${height}`;
        if (this._loading?.key === key)
            return;
        this._loading?.cancellable.cancel();
        const loading = { key, cancellable: new Gio.Cancellable() };
        this._loading = loading;
        if (this._layers.length === 0)
            this._showSpinner();

        let cachedPath = null;
        try {
            cachedPath = await this._imageCache.getImage(
                path, width, height, loading.cancellable
            );
            if (loading.cancellable.is_cancelled())
                return;
            this._loading = null;
            this._showImage(path, cachedPath);
            this._failures = 0;
        } catch (error) {
            if (loading.cancellable.is_cancelled())
                return;
            console.warn(`Unable to load image ${path}: ${error}`);
            this._loading = null;
            // Prepare it again next time, in case the prepared copy is damaged.
            if (cachedPath)
                GLib.unlink(cachedPath);
            if (this._layers.length === 0)
                this._showMessage(_('Unable to load image'));
            if (this._folder.files.length > 1 && this._failures++ < MAX_QUICK_RETRIES)
                this._scheduleChange(MIN_CHANGE_DELAY_SECONDS);
        }
    }

    // The exact size in screen pixels: resizing again while drawing would blur.
    _getImageSize() {
        const { width, height } = getGeometry(this._profile);
        const scale = Math.min(
            Math.max(1, this.actor.get_resource_scale()),
            MAX_IMAGE_SIZE / Math.max(width, height)
        );
        return {
            width: Math.ceil(width * scale),
            height: Math.ceil(height * scale),
        };
    }

    _queueResize() {
        if (this._resizeId)
            GLib.Source.remove(this._resizeId);
        this._resizeId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, RESIZE_DELAY_MS, () => {
                this._resizeId = 0;
                this._refresh();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _showImage(path, cachedPath) {
        const previous = this._layers.at(-1);
        if (previous?.cachedPath === cachedPath)
            return;

        const layer = createImageLayer(
            cachedPath, () => getGeometry(this._profile).radius
        );
        this._clearPlaceholder();
        layer.imagePath = path;
        layer.cachedPath = cachedPath;
        layer.set_size(this.actor.width, this.actor.height);
        this.actor.insert_child_below(layer, this._rimLight.actor);
        this._layers.push(layer);

        const duration = previous ? this._getCrossfadeDuration() : FADE_MS;
        fade(layer, 255, duration);
        if (previous) {
            fade(previous, 0, duration, () => {
                this._layers = this._layers.filter(other => other !== previous);
                previous.destroy();
            });
        }
    }

    _getCrossfadeDuration() {
        if (prefersReducedMotion())
            return 0;
        // Finish within half the time an image is shown.
        return Math.min(
            this._profile.fadeDuration, this._profile.widgetTimeout * 500
        );
    }

    _showSpinner() {
        const spinner = new Spinner(32);
        spinner.style = 'color: white;';
        spinner.play();
        this._showPlaceholder(spinner, 'transparent');
    }

    _showMessage(text) {
        this._loading?.cancellable.cancel();
        this._loading = null;
        const { width, height } = this.actor;
        const fontSize = Math.max(10, Math.min(width, height) / 18);
        this._showPlaceholder(new St.Label({
            text,
            style: `color: white; font-size: ${fontSize}px; text-align: center;`,
        }), 'rgb(24, 24, 24)');
    }

    _showPlaceholder(child, background) {
        this._clearContent();
        child.set({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const { width, height, radius } = getGeometry(this._profile);
        this._placeholder = new St.Bin({
            child,
            width,
            height,
            style: `background-color: ${background}; border-radius: ${radius}px;`,
        });
        this.actor.insert_child_below(this._placeholder, this._rimLight.actor);
    }

    _clearPlaceholder() {
        this._placeholder?.destroy();
        this._placeholder = null;
    }

    _clearContent() {
        this._clearPlaceholder();
        const layers = this._layers;
        this._layers = [];
        for (const layer of layers)
            layer.destroy();
    }
}
