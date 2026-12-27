import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { Spinner } from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { getRectangle, keepReachable } from './arrange.js';
import { roundedRectangle } from './drawing.js';
import { HIGHLIGHT_KEYS } from './highlight.js';
import { ImageFolder } from './imageFolder.js';
import { createMessage } from './message.js';
import { MediaPlayer } from './mediaPlayer.js';
import { isAnimation, isVideo } from './mediaTypes.js';
import { getGeometry } from './profiles.js';
import { prefersReducedMotion, RimLight } from './rimLight.js';
import { getScaleFactor, scaled } from './scale.js';
import { isCovered } from './windows.js';

const FADE_MS = 500;
const MIN_CHANGE_DELAY_SECONDS = 5;
// Images in a row that may fail to load before waiting for the next change.
const MAX_QUICK_RETRIES = 5;
// Wait for a size to settle before preparing the image for it.
const RESIZE_DELAY_MS = 300;
const MAX_IMAGE_SIZE = 4096;
// Looking at all windows for every movement of the pointer would be wasteful.
const COVER_CHECK_MS = 250;

function fade(actor, opacity, duration, onComplete) {
    actor.ease({
        opacity,
        duration,
        mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
        onComplete,
    });
}

const roundCorners = radius => `border-radius: ${radius / getScaleFactor()}px;`;

// Drawn with Cairo rather than as a CSS background, because the shell keeps
// every CSS background image in memory for good.
function createImageLayer(cachedPath, getRadius) {
    const surface = Cairo.ImageSurface.createFromPNG(cachedPath);
    const imageWidth = surface.getWidth();
    const imageHeight = surface.getHeight();
    // A drawing area doesn't show its children, such as a video on top.
    const layer = new St.Widget({ opacity: 0 });
    const picture = new St.DrawingArea();
    layer.add_child(picture);
    layer.resize = (width, height) => {
        layer.set_size(width, height);
        picture.set_size(width, height);
        picture.queue_repaint();
    };
    picture.connect('repaint', () => {
        const cr = picture.get_context();
        const [width, height] = picture.get_surface_size();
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
    layer.connect('destroy', () => {
        layer.player?.destroy();
        layer.player = null;
        // Free the pixels right away instead of at some later garbage collection.
        surface.finish();
    });
    return layer;
}

/** One image frame on the desktop. */
export class Frame {
    /**
     * @param {object} profile - settings, see profiles.js
     * @param {ImageCache} imageCache
     * @param {string} playerPath - path of playMedia.js
     * @param {Function} getReservedPaths - images shown by the other frames
     */
    constructor(profile, imageCache, playerPath, getReservedPaths) {
        this._playerPath = playerPath;
        this._imageCache = imageCache;
        this._getReservedPaths = getReservedPaths;
        this._profile = null;
        this._folder = null;
        this._excluded = new Set();
        // Files that had their turn since all others had theirs.
        this._seen = new Set();
        this._fileName = null;
        this._changedAt = 0;
        this._failures = 0;
        this._changeId = 0;
        this._resizeId = 0;
        this._loading = null;
        this._placeholder = null;
        this._shadow = null;
        this._covered = false;
        this._coverCheckedAt = 0;
        // Image layers; the last one is current, earlier ones are fading out.
        this._layers = [];

        this.actor = new St.Widget({ visible: false, opacity: 0 });
        // Moved to a monitor with another scale.
        this.actor.connect('resource-scale-changed', () => this._queueResize());
        // On top of the picture, below the light.
        this._outline = new St.Widget({ opacity: 0 });
        this.actor.add_child(this._outline);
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

    get profile() {
        return this._profile;
    }

    /** Where the frame is on the desktop. */
    get rectangle() {
        const { x, y, width, height } = this.actor;
        return { x, y, width, height };
    }

    // Files in the folder that may be shown.
    get _files() {
        return this._folder?.files?.filter(name => !this._excluded.has(name)) ?? null;
    }

    /** Cast a shadow, to show that the frame can be moved. */
    setLifted(lifted) {
        this._shadow?.destroy();
        this._shadow = null;
        if (lifted) {
            this._shadow = new St.Widget();
            this.actor.insert_child_at_index(this._shadow, 0);
            this._applyShape();
        }
        this._coverCheckedAt = 0;
        this._updatePlayers();
    }

    /** Images that other frames should not show right now. */
    get shownPaths() {
        return [this.currentPath, ...this._layers.map(layer => layer.imagePath)];
    }

    /** Light the frame up near the pointer, unless nobody can see it. */
    setPointer(x, y) {
        if (!this._profile.highlight)
            return;
        if (this._isCovered())
            this._rimLight.turnOff();
        else
            this._rimLight.setPointer(x, y);
    }

    /** The monitors or their scale changed. */
    adaptToMonitors() {
        this._applyPosition();
        this._applyShape();
        this._refresh();
    }

    update(profile) {
        const previous = this._profile;
        const changed = (...keys) =>
            !previous || keys.some(key => previous[key] !== profile[key]);
        this._profile = profile;

        const folderChanged = changed('imagePath');
        const visibilityChanged = changed('visible');
        const excludedChanged = profile.excluded.length !== this._excluded.size ||
            profile.excluded.some(name => !this._excluded.has(name));
        if (excludedChanged)
            this._excluded = new Set(profile.excluded);
        const shapeChanged =
            changed('widgetSize', 'widgetAspectRatio', 'widgetCornerRadius');

        this._applyPosition();
        if (shapeChanged)
            this._applyShape();
        else if (changed(...HIGHLIGHT_KEYS))
            this._applyHighlight();
        if (folderChanged) {
            this._cancelLoading();
            this._fileName = null;
            this._seen.clear();
            this._failures = 0;
            this._clearContent();
        }
        if (folderChanged || visibilityChanged)
            this._openFolder();
        if (visibilityChanged)
            this._applyVisibility();
        if (folderChanged || visibilityChanged || excludedChanged)
            this._refresh();
        else if (shapeChanged)
            this._queueResize();
        // Sound can't be added to a video that was opened without.
        if (previous && changed('videoSound'))
            this._restartVideo();
        else if (changed('videoVolume', 'videoSpeed', 'videoRepeat', 'videoPauseCovered'))
            this._updatePlayers();
        if (visibilityChanged || changed('widgetTimeout', 'videoRepeat'))
            this._scheduleChange();
    }

    /** Show another random picture; each has its turn before one comes again. */
    nextImage() {
        const reserved = this._getReservedPaths();
        const { path } = this._folder;
        const available = this._files.filter(name => !reserved.has(`${path}/${name}`));
        let candidates = available.filter(name => !this._seen.has(name));
        if (candidates.length === 0) {
            this._seen.clear();
            const others = available.filter(name => name !== this._fileName);
            candidates = others.length > 0 ? others : available;
        }

        this._changedAt = GLib.get_monotonic_time();
        this._fileName =
            candidates[Math.floor(Math.random() * candidates.length)] ?? null;
        this._seen.add(this._fileName);
        this._scheduleChange();
        if (this._fileName) {
            this._loadImage().catch(logError);
        } else {
            this._showMessage('image-x-generic-symbolic', _('Nothing left to show'),
                _('Other frames already show the pictures in this folder'));
        }
    }

    _stop() {
        this._cancelLoading();
        this._folder?.destroy();
        this._folder = null;
        if (this._changeId)
            GLib.Source.remove(this._changeId);
        this._changeId = 0;
        if (this._resizeId)
            GLib.Source.remove(this._resizeId);
        this._resizeId = 0;
    }

    _cancelLoading() {
        this._loading?.cancellable.cancel();
        this._loading = null;
    }

    // Whether a window hides the frame, as of a moment ago.
    _isCovered() {
        const now = GLib.get_monotonic_time();
        if (now - this._coverCheckedAt > COVER_CHECK_MS * 1000) {
            this._coverCheckedAt = now;
            // While it is moved, it is above all windows.
            this._covered = !this._shadow && isCovered(this.rectangle);
        }
        return this._covered;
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
            this._cancelLoading();
            fade(this.actor, 0, FADE_MS, () => {
                this.actor.hide();
                this._clearContent();
            });
        }
    }

    // Where it was left, or on the closest monitor if that one is gone.
    _applyPosition() {
        const { x, y } = keepReachable(
            getRectangle(this._profile), Main.layoutManager.monitors
        );
        this.actor.set_position(x, y);
    }

    _applyShape() {
        const { width, height, radius } = getGeometry(this._profile);
        this.actor.set_size(width, height);
        this._applyHighlight();
        this._rimLight.setGeometry(width, height, radius);
        this._outline.set_size(width, height);
        this._shadow?.set({
            width,
            height,
            style: `${roundCorners(radius)} background-color: rgba(0, 0, 0, 0.3);` +
                'box-shadow: 0 8px 24px 2px rgba(0, 0, 0, 0.55);',
        });
        for (const layer of this._layers) {
            layer.resize(width, height);
            layer.player?.setShape(width, height, radius);
        }
    }

    _applyHighlight() {
        const { lineWidth, lineStrength, highlight } = this._profile;
        this._outline.style = roundCorners(getGeometry(this._profile).radius) +
            `border: ${lineWidth}px solid rgba(255, 255, 255, ${lineStrength / 100});`;
        this._rimLight.setHighlight({ ...this._profile, lineWidth: scaled(lineWidth) });
        this._rimLight.actor.visible = highlight;
        if (!highlight)
            this._rimLight.turnOff();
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
                // A video that isn't repeated is shown until its end.
                if (this._files?.length > 0 && !this._isPlayingOnce())
                    this.nextImage();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    // Show what fits the current settings and folder, keeping a valid image.
    _refresh() {
        if (!this._profile.visible)
            return;
        const { missing } = this._folder ?? {};
        const files = this._files;
        if (!this._folder) {
            this._showMessage('folder-pictures-symbolic', _('No pictures yet'),
                _('Choose a folder in the settings of this frame'));
        } else if (missing) {
            this._showMessage('dialog-warning-symbolic', _('Folder not found'),
                _('Choose another one in the settings of this frame'));
        } else if (!files) {
            this._showSpinner();
        } else if (files.length === 0) {
            this._fileName = null;
            if (this._folder.files.length === 0) {
                this._showMessage('folder-pictures-symbolic', _('This folder is empty'),
                    _('Add some pictures or videos to it'));
            } else {
                this._showMessage('image-x-generic-symbolic', _('No pictures ticked'),
                    _('Tick some in the settings of this frame'));
            }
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
                this._showMessage('image-missing-symbolic', _('Unable to load image'));
            if (this._files.length > 1 && this._failures++ < MAX_QUICK_RETRIES)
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
        if (previous?.cachedPath === cachedPath) {
            // Its player stopped unexpectedly.
            if (previous.canReplay && !previous.player)
                this._play(previous);
            return;
        }

        const layer = createImageLayer(
            cachedPath, () => getGeometry(this._profile).radius
        );
        this._clearPlaceholder();
        layer.imagePath = path;
        layer.cachedPath = cachedPath;
        layer.resize(this.actor.width, this.actor.height);
        this.actor.insert_child_below(layer, this._outline);
        this._layers.push(layer);
        this._play(layer);

        const duration = previous ? this._getCrossfadeDuration() : FADE_MS;
        // The older ones go away once it covers them, also if some were still fading.
        fade(layer, 255, duration, () => {
            const older = this._layers.slice(0, Math.max(0, this._layers.indexOf(layer)));
            this._layers = this._layers.filter(other => !older.includes(other));
            older.forEach(other => other.destroy());
        });
        if (previous) {
            // The same picture in another size stays below it. If both were fading,
            // the desktop would shine through.
            if (previous.imagePath !== path)
                fade(previous, 0, duration);
        } else {
            this._outline.opacity = 0;
            fade(this._outline, 255, duration);
        }
    }

    // Playing -----------------------------------------------------------------

    // Animations and videos play on top of a still picture of them.
    _play(layer) {
        const video = isVideo(layer.imagePath);
        if (!video && !isAnimation(layer.imagePath))
            return;
        const player = new MediaPlayer(
            this._playerPath, layer.imagePath, this._getImageSize(),
            this._getPlayerOptions(video), () => this._isCovered(),
            () => this._onPlayerStopped(layer)
        );
        player.isVideo = video;
        const { width, height, radius } = getGeometry(this._profile);
        player.setShape(width, height, radius);
        layer.add_child(player.actor);
        layer.player = player;
    }

    _getPlayerOptions(video) {
        const { videoSound, videoVolume, videoSpeed, videoRepeat, videoPauseCovered } =
            this._profile;
        return {
            sound: video && videoSound,
            volume: videoVolume,
            speed: videoSpeed,
            repeat: videoRepeat,
            pauseCovered: !video || videoPauseCovered,
        };
    }

    _updatePlayers() {
        for (const { player } of this._layers)
            player?.setOptions(this._getPlayerOptions(player.isVideo));
    }

    _restartVideo() {
        const layer = this._layers.at(-1);
        if (!layer?.player?.isVideo)
            return;
        layer.player.destroy();
        this._play(layer);
    }

    _isPlayingOnce() {
        const player = this._layers.at(-1)?.player;
        return !!player?.isVideo && !this._profile.videoRepeat;
    }

    // At the end of a video, or when it can't be played. The still remains.
    _onPlayerStopped(layer) {
        const { isVideo: video, hasPlayed } = layer.player;
        layer.player.destroy();
        layer.player = null;
        layer.canReplay = hasPlayed;
        // Without a folder, the frame is just being hidden.
        if (layer !== this._layers.at(-1) || !video || !this._folder)
            return;
        if (!hasPlayed || this._loading) {
            this._scheduleChange();
            return;
        }
        this.nextImage();
        // The only one in the folder.
        if (this.currentPath === layer.imagePath)
            this._play(layer);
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
        this._showPlaceholder(spinner);
    }

    _showMessage(icon, title, details = null) {
        this._cancelLoading();
        const { width, height } = getGeometry(this._profile);
        const scale = getScaleFactor();
        this._showPlaceholder(
            createMessage(icon, title, details, width / scale, height / scale),
            'background-gradient-direction: vertical;' +
            'background-gradient-start: #3a3a42; background-gradient-end: #232328;'
        );
        this._outline.opacity = 255;
    }

    _showPlaceholder(child, style = '') {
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
            style: `${style} ${roundCorners(radius)}`,
        });
        this.actor.insert_child_below(this._placeholder, this._outline);
    }

    _clearPlaceholder() {
        this._placeholder?.destroy();
        this._placeholder = null;
    }

    _clearContent() {
        this._clearPlaceholder();
        this._outline.remove_all_transitions();
        this._outline.opacity = 0;
        const layers = this._layers;
        this._layers = [];
        for (const layer of layers)
            layer.destroy();
    }
}
