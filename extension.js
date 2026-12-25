import St from 'gi://St';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import Shell from 'gi://Shell';
import Clutter from 'gi://Clutter';
import Cairo from 'cairo';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

/**
 * Picture Desktop Widget extension
 * - Manages multiple widget "profiles" each showing random images from a folder
 * - Caches file lists per-profile and monitors directories for changes
 * - Applies layout and CSS styling directly to St.Widget instances
 *
 * Performance notes:
 * - Scanning is depth-limited and capped to avoid blocking on huge folders
 * - Directory monitors trigger lightweight refreshes and mark profiles for rescans
 */
// Scanning limits to avoid blocking on extremely large folders
const MAX_SCAN_DEPTH = 6;
const MAX_SCAN_FILES = 20000;
const MAX_SCAN_ENTRIES_PER_BATCH = 40;
const SCAN_BATCH_DELAY_MS = 16;
const STARTUP_PROFILE_STAGGER_MS = 150;
const WIDGET_VISIBILITY_FADE_MS = 500;
const POINTER_POLL_INTERVAL_MS = 16;
const MONITOR_RATE_LIMIT_MS = 500;
const MONITOR_DEBOUNCE_MS = 400;
const SKIP_DOT_DIRS = true;
const SUPPORTED_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg'];
const DEBUG_LOGGING =
    GLib.getenv('PICTURE_DESKTOP_WIDGET_DEBUG') === '1';

function debugWarn(message) {
    if (DEBUG_LOGGING)
        console.warn(message);
}

function appendWidgetRimPath(cr, x, y, width, height, radius) {
    const cornerRadius = Math.min(radius, width / 2, height / 2);
    cr.newPath();
    if (cornerRadius <= 0) {
        cr.rectangle(x, y, width, height);
        cr.closePath();
        return;
    }

    cr.moveTo(x + cornerRadius, y);
    cr.lineTo(x + width - cornerRadius, y);
    cr.arc(
        x + width - cornerRadius, y + cornerRadius,
        cornerRadius, -Math.PI / 2, 0
    );
    cr.lineTo(x + width, y + height - cornerRadius);
    cr.arc(
        x + width - cornerRadius, y + height - cornerRadius,
        cornerRadius, 0, Math.PI / 2
    );
    cr.lineTo(x + cornerRadius, y + height);
    cr.arc(
        x + cornerRadius, y + height - cornerRadius,
        cornerRadius, Math.PI / 2, Math.PI
    );
    cr.lineTo(x, y + cornerRadius);
    cr.arc(
        x + cornerRadius, y + cornerRadius,
        cornerRadius, Math.PI, 3 * Math.PI / 2
    );
    cr.closePath();
}

// Check the compositor preference before starting image cross-fades.
function isReducedMotionEnabled() {
    const reducedMotionEnum = St.ReducedMotion;
    if (!reducedMotionEnum || reducedMotionEnum.REDUCE === undefined)
        return false;

    const settings = St.Settings?.get?.();
    return !!settings &&
        settings.reducedMotion === reducedMotionEnum.REDUCE;
}

export default class PictureDesktopWidgetExtension extends Extension {
    // Restore saved profiles and initialize their widgets, monitors, and timers.
    enable() {
        this.settings = this.getSettings();
        this._dirMonitors = new Map();
        this._profiles = this._normalizeProfiles(this._loadProfiles());
        this._widgetByProfileId = new Map();
        this._imageTicketByProfileId = new Map();
        this._pendingWidgetRemovals = new Set();
        this._startupProfileQueue = [];
        this._startupRefreshId = 0;
        this._timeoutIds = new Map();
        this._monitorDebounceTimeoutIds = new Map();
        this._scanJobs = new Map();
        this._displayImagePaths = new Map();
        this._imageProcessingJobs = new Map();
        this._reloadingProfiles = false;
        this._pointerPollId = 0;

        if (this._profiles.length === 0) {
            this._profiles = [this._createDefaultProfile()];
        }
        this._rebuildProfileIndex();

        // Create all widgets and start their timers BEFORE saving, to prevent
        // the 'changed::widget-profiles' signal from triggering _reloadProfiles
        // mid-initialization and causing duplicate work.
        this._reloadingProfiles = true;
        try {
            this._profiles.forEach(profile => {
                this._createWidget(profile);
                this._installDirMonitor(profile);
                this._scheduleProfileRefresh(profile);
            });
            this._startupProfileQueue = this._profiles.map(profile => profile.id);
            this._scheduleStartupProfileRefresh();
            this._saveProfiles(this._profiles);
        } finally {
            this._reloadingProfiles = false;
        }

        this.settings.connectObject(
            'changed::widget-profiles',
            this._reloadProfiles,
            this
        );
        this._pointerPollId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            POINTER_POLL_INTERVAL_MS,
            () => {
                const [pointerX, pointerY] = global.get_pointer();
                this._updateWidgetRimLights(pointerX, pointerY);
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    // Stop asynchronous work and release resources created during enable().
    disable() {
        this._reloadingProfiles = true;

        if (this._startupRefreshId) {
            GLib.Source.remove(this._startupRefreshId);
            this._startupRefreshId = 0;
        }
        this._startupProfileQueue = [];

        for (const timeoutId of this._timeoutIds.values()) {
            if (timeoutId) {
                GLib.Source.remove(timeoutId);
            }
        }
        this._timeoutIds.clear();
        for (const profileId of this._monitorDebounceTimeoutIds.keys()) {
            this._clearMonitorRefreshDebounce(profileId);
        }
        this._monitorDebounceTimeoutIds.clear();
        for (const job of this._scanJobs.values()) {
            this._cancelImageScan(job);
        }
        this._scanJobs.clear();
        this._invalidateResizedImageCache();

        if (this._pointerPollId) {
            GLib.Source.remove(this._pointerPollId);
            this._pointerPollId = 0;
        }

        if (this.settings)
            this.settings.disconnectObject(this);

        for (const widget of this._widgetByProfileId.values()) {
            if (widget) {
                widget.remove_all_transitions();
                widget.destroy();
            }
        }
        this._widgetByProfileId.clear();
        this._imageTicketByProfileId.clear();
        for (const widget of this._pendingWidgetRemovals) {
            widget.remove_all_transitions();
            widget.destroy();
        }
        this._pendingWidgetRemovals.clear();
        // Cancel any directory monitors
        if (this._dirMonitors) {
            for (const profileId of this._dirMonitors.keys()) {
                this._removeDirMonitor(profileId);
            }
            this._dirMonitors.clear();
        }
        this._profiles = [];
        this._profileById = new Map();
        this.settings = null;
    }

    _scheduleStartupProfileRefresh() {
        if (this._startupRefreshId) {
            GLib.Source.remove(this._startupRefreshId);
            this._startupRefreshId = 0;
        }
        if (this._startupProfileQueue.length === 0)
            return;

        this._startupRefreshId = GLib.idle_add(
            GLib.PRIORITY_DEFAULT_IDLE,
            () => {
                this._startupRefreshId = 0;
                const profileId = this._startupProfileQueue.shift();
                const profile = this._profileById.get(profileId);
                if (profile)
                    this._refreshProfile(profile, true);

                if (this._startupProfileQueue.length > 0) {
                    if (this._startupRefreshId)
                        GLib.Source.remove(this._startupRefreshId);
                    this._startupRefreshId = 0;
                    this._startupRefreshId = GLib.timeout_add(
                        GLib.PRIORITY_DEFAULT,
                        STARTUP_PROFILE_STAGGER_MS,
                        () => {
                            this._startupRefreshId = 0;
                            this._scheduleStartupProfileRefresh();
                            return GLib.SOURCE_REMOVE;
                        }
                    );
                }
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _installDirMonitor(profile) {
        // Install a Gio.File monitor for `profile.imagePath` so that
        // adding/removing files in the directory triggers an update.
        // This is intentionally lightweight: we mark `requiresRescan` and
        // trigger the normal refresh cycle rather than doing a full scan
        // in the monitor callback.
        if (!profile || !profile.imagePath)
            return;
        const configuredFolder = Gio.File.new_for_path(profile.imagePath);
        const monitorFolder = configuredFolder.query_exists(null)
            ? configuredFolder
            : configuredFolder.get_parent();
        if (!monitorFolder || !monitorFolder.query_exists(null))
            return;
        try {
            // Remove existing monitor for this profile if present
            this._removeDirMonitor(profile.id);

            const monitor = monitorFolder.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            monitor.set_rate_limit(MONITOR_RATE_LIMIT_MS);
            monitor.connectObject('changed', () => {
                this._queueMonitorRefresh(profile.id);
            }, this);
            this._dirMonitors.set(profile.id, monitor);
        } catch (error) {
            debugWarn(`Failed to install monitor for ${profile.imagePath}: ${error}`);
        }
    }

    _removeDirMonitor(profileId) {
        // Cancel and remove a previously installed directory monitor.
        if (!this._dirMonitors)
            return;
        const monitor = this._dirMonitors.get(profileId);
        if (monitor) {
            this._disconnectAndCancelMonitor(monitor);
            this._dirMonitors.delete(profileId);
        }
        this._clearMonitorRefreshDebounce(profileId);
    }

    // Disconnect its callbacks before cancelling the filesystem monitor.
    _disconnectAndCancelMonitor(monitor) {
        if (!monitor)
            return;
        monitor.disconnectObject(this);
        monitor.cancel();
    }

    _createDefaultProfile() {
        // Create a sane default profile used when none are configured.
        return this._normalizeProfile({
            id: `profile-${Math.random().toString(36).slice(2, 10)}`,
            name: 'Default widget',
            imagePath: '',
            widgetSize: 200,
            widgetPositionX: 100,
            widgetPositionY: 100,
            widgetAspectRatio: 1.0,
            widgetTimeout: 60,
            fadeDuration: 700,
            widgetCornerRadius: 20,
            timeLastUpdate: 0,
            currentImagePath: '',
            cachedFiles: [],
            cachedFolderPath: '',
            visible: true,
            requiresRescan: true,
        });
    }

    _normalizeProfile(profile = {}, fallback = {}) {
        // Normalize profile values providing fallback defaults and type coercion.
        const profileVisible = profile.visible;
        const fallbackVisible = fallback.visible;

        const normalized = {
            id: profile.id ||
                 fallback.id ||
                 `profile-${Math.random().toString(36).slice(2, 10)}`,
            name: profile.name || fallback.name || _('Default widget'),
            imagePath: profile.imagePath ?? fallback.imagePath ?? '',
            widgetSize: Number.isFinite(Number(profile.widgetSize))
                ? Number(profile.widgetSize)
                : (Number.isFinite(Number(fallback.widgetSize))
                    ? Number(fallback.widgetSize)
                    : 200),
            widgetPositionX: Number.isFinite(Number(profile.widgetPositionX))
                ? Number(profile.widgetPositionX)
                : (Number.isFinite(Number(fallback.widgetPositionX))
                    ? Number(fallback.widgetPositionX)
                    : 100),
            widgetPositionY: Number.isFinite(Number(profile.widgetPositionY))
                ? Number(profile.widgetPositionY)
                : (Number.isFinite(Number(fallback.widgetPositionY))
                    ? Number(fallback.widgetPositionY)
                    : 100),
            widgetAspectRatio: Number.isFinite(Number(profile.widgetAspectRatio))
                ? Number(profile.widgetAspectRatio)
                : (Number.isFinite(Number(fallback.widgetAspectRatio))
                    ? Number(fallback.widgetAspectRatio)
                    : 1.0),
            widgetTimeout: Number.isFinite(Number(profile.widgetTimeout))
                ? Number(profile.widgetTimeout)
                : (Number.isFinite(Number(fallback.widgetTimeout))
                    ? Number(fallback.widgetTimeout)
                    : 60),
            fadeDuration: Number.isFinite(Number(profile.fadeDuration))
                ? Number(profile.fadeDuration)
                : (Number.isFinite(Number(fallback.fadeDuration))
                    ? Number(fallback.fadeDuration)
                    : 700),
            widgetCornerRadius: Number.isFinite(Number(profile.widgetCornerRadius))
                ? Number(profile.widgetCornerRadius)
                : (Number.isFinite(Number(fallback.widgetCornerRadius))
                    ? Number(fallback.widgetCornerRadius)
                    : 20),
            timeLastUpdate: Number.isFinite(Number(profile.timeLastUpdate))
                ? Number(profile.timeLastUpdate)
                : (Number.isFinite(Number(fallback.timeLastUpdate))
                    ? Number(fallback.timeLastUpdate)
                    : 0),
            currentImagePath: profile.currentImagePath ?? fallback.currentImagePath ?? '',
            cachedFiles: Array.isArray(profile.cachedFiles)
                ? profile.cachedFiles
                : (Array.isArray(fallback.cachedFiles) ? fallback.cachedFiles : []),
            cachedFolderPath: profile.cachedFolderPath ?? fallback.cachedFolderPath ?? '',
            visible: profileVisible === undefined
                ? fallbackVisible !== false
                : profileVisible !== false,
            requiresRescan: profile.requiresRescan === true ||
                            fallback.requiresRescan === true ||
                            (profile.requiresRescan === undefined &&
                             fallback.requiresRescan === undefined),
        };

        if (normalized.widgetSize < 20) normalized.widgetSize = 20;
        if (normalized.widgetTimeout < 5) normalized.widgetTimeout = 5;
        if (normalized.fadeDuration < 0) normalized.fadeDuration = 0;
        if (normalized.fadeDuration > 3000) normalized.fadeDuration = 3000;
        if (normalized.widgetCornerRadius < 0) normalized.widgetCornerRadius = 0;
        return normalized;
    }

    // Validate the stored collection and normalize each profile.
    _normalizeProfiles(profiles) {
        if (!Array.isArray(profiles)) return [];
        return profiles.map(p => this._normalizeProfile(p));
    }

    // Rebuild the lookup map after the profile collection changes.
    _rebuildProfileIndex() {
        this._profileById = new Map(this._profiles.map(profile => [profile.id, profile]));
    }

    // Cancel a pending refresh queued by a directory monitor.
    _clearMonitorRefreshDebounce(profileId) {
        const timeoutId = this._monitorDebounceTimeoutIds.get(profileId);
        if (timeoutId) {
            GLib.Source.remove(timeoutId);
            this._monitorDebounceTimeoutIds.delete(profileId);
        }
    }

    // Coalesce bursts of filesystem events into one profile rescan.
    _queueMonitorRefresh(profileId) {
        if (!profileId || this._monitorDebounceTimeoutIds.has(profileId))
            return;

        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MONITOR_DEBOUNCE_MS, () => {
            this._monitorDebounceTimeoutIds.delete(profileId);
            const profile = this._profileById.get(profileId);
            if (!profile)
                return GLib.SOURCE_REMOVE;
            this._invalidateResizedImageCache();
            profile.requiresRescan = true;
            this._refreshProfile(profile, false);
            this._installDirMonitor(profile);
            this._scheduleProfileRefresh(profile);
            return GLib.SOURCE_REMOVE;
        });
        this._monitorDebounceTimeoutIds.set(profileId, timeoutId);
    }

    _loadProfiles() {
        // Load serialized profiles from GSettings. Be defensive: a corrupt
        // value should not crash the extension.
        try {
            const raw = this.settings.get_string('widget-profiles');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed;
            }
        } catch (error) {
            debugWarn(`Unable to parse widget profiles: ${error}`);
        }
        return [];
    }

    // Persist profile settings while leaving transient state in memory.
    _saveProfiles(profiles = this._profiles) {
        if (!this.settings) return;
        const toSave = this._normalizeProfiles(profiles.map(profile => {
            const {
                currentImagePath,
                cachedFiles,
                cachedFolderPath,
                requiresRescan,
                timeLastUpdate,
                ...persistentProfile
            } = profile;
            return persistentProfile;
        }));
        const serializedProfiles = JSON.stringify(toSave);
        if (this.settings.get_string('widget-profiles') !== serializedProfiles)
            this.settings.set_string('widget-profiles', serializedProfiles);
        if (!this.settings.get_string('active-profile-id') && toSave[0]) {
            this.settings.set_string('active-profile-id', toSave[0].id);
        }
    }

    _createWidget(profile) {
        // Create an St.Widget and attach it to GNOME's background group.
        if (this._widgetByProfileId.has(profile.id)) {
            return this._widgetByProfileId.get(profile.id);
        }
        const widget = new St.Widget();
        widget._profileId = profile.id;
        widget._imageLayers = [new St.Widget(), new St.Widget()];
        widget._activeImageLayer = -1;
        widget._displayedImagePath = '';
        widget._imageTransitionId = 0;
        for (const layer of widget._imageLayers)
            layer._imageTicket = '';
        widget._visibilityTransitionId = 0;
        widget._visibilityAnimating = false;
        widget._visibilityTarget = profile.visible !== false;
        widget._startupFadePending = profile.visible !== false;
        for (const layer of widget._imageLayers) {
            layer.opacity = 0;
            layer.visible = false;
            widget.add_child(layer);
        }
        const redOverlay = new St.DrawingArea({
            reactive: false,
            can_focus: false,
        });
        widget._redOverlay = redOverlay;
        widget._redOverlayState = {
            active: false,
            inside: false,
            x: 0,
            y: 0,
            targetX: 0,
            targetY: 0,
            initialized: false,
            tickCallbackId: 0,
            lastFrameTime: 0,
        };
        redOverlay.connect('repaint', area => {
            const state = widget._redOverlayState;
            const profile = this._profileById.get(widget._profileId);
            const cr = area.get_context();
            try {
                const [width, height] = area.get_surface_size();
                cr.setOperator(Cairo.Operator.CLEAR);
                cr.paint();
                cr.setOperator(Cairo.Operator.OVER);
                if (!profile || width <= 0 || height <= 0)
                    return;

                const radiusPercent = Math.max(
                    0,
                    Number(profile.widgetCornerRadius) || 0
                ) / 100;
                const inset = 1;
                const radius = radiusPercent *
                    Math.min(width, height) / 2;
                const frameRadius = Math.max(0, radius - inset);
                const frameWidth = Math.max(0, width - inset * 2);
                const frameHeight = Math.max(0, height - inset * 2);

                appendWidgetRimPath(
                    cr, inset, inset, frameWidth, frameHeight, frameRadius
                );
                cr.setLineWidth(3);
                cr.setLineJoin(Cairo.LineJoin.ROUND);
                cr.setSourceRGBA(1, 0, 0, 0.65);
                cr.stroke();

                if (!state?.active)
                    return;

                if (state.inside) {
                    cr.arc(state.x, state.y, 4, 0, Math.PI * 2);
                    cr.setSourceRGBA(0, 1, 0, 1);
                    cr.fill();
                    cr.arc(state.x, state.y, 1.5, 0, Math.PI * 2);
                    cr.setSourceRGBA(1, 1, 1, 0.95);
                    cr.fill();
                }

                const lightRadius = Math.hypot(width, height) * 0.55;
                const light = new Cairo.RadialGradient(
                    state.x, state.y, 0,
                    state.x, state.y, lightRadius
                );
                light.addColorStopRGBA(0, 0, 1, 0, 1);
                light.addColorStopRGBA(0.18, 0, 1, 0, 0.85);
                light.addColorStopRGBA(0.42, 0, 1, 0, 0.3);
                light.addColorStopRGBA(1, 0, 1, 0, 0);
                appendWidgetRimPath(
                    cr, inset, inset, frameWidth, frameHeight, frameRadius
                );
                cr.setLineWidth(5);
                cr.setLineJoin(Cairo.LineJoin.ROUND);
                cr.setSource(light);
                cr.stroke();
            } finally {
                cr.$dispose();
            }
        });
        widget.add_child(redOverlay);
        this._raiseWidgetRedOverlay(widget);
        widget.visible = profile.visible !== false;
        widget.opacity = 0;
        Main.layoutManager._backgroundGroup.add_child(widget);
        this._widgetByProfileId.set(profile.id, widget);
        return widget;
    }

    _updateWidgetRimLights(pointerX, pointerY) {
        for (const widget of this._widgetByProfileId.values()) {
            const profile = this._profileById.get(widget._profileId);
            const overlay = widget._redOverlay;
            const state = widget._redOverlayState;
            if (!profile || !overlay || !state)
                continue;

            const [x, y] = overlay.get_transformed_position();
            const [transformedWidth, transformedHeight] =
                overlay.get_transformed_size();
            if (transformedWidth <= 0 || transformedHeight <= 0)
                continue;

            const inside = widget.visible && profile.visible !== false &&
                pointerX >= x && pointerX <= x + transformedWidth &&
                pointerY >= y && pointerY <= y + transformedHeight;
            const localX = (pointerX - x) * overlay.width /
                transformedWidth;
            const localY = (pointerY - y) * overlay.height /
                transformedHeight;
            const active = widget.visible && profile.visible !== false;
            const stateChanged = state.active !== active ||
                state.inside !== inside;
            state.targetX = localX;
            state.targetY = localY;
            state.active = active;
            state.inside = inside;

            if (!state.initialized) {
                state.x = localX;
                state.y = localY;
                state.initialized = true;
            }

            if (stateChanged)
                overlay.queue_repaint();

            if (active && !state.tickCallbackId &&
                (Math.abs(state.targetX - state.x) >= 0.1 ||
                 Math.abs(state.targetY - state.y) >= 0.1)) {
                state.tickCallbackId = overlay.add_tick_callback(
                    (_actor, frameClock) => {
                        if (!state.active) {
                            state.tickCallbackId = 0;
                            state.lastFrameTime = 0;
                            return false;
                        }

                        const frameTime = frameClock.get_frame_time();
                        const elapsed = state.lastFrameTime > 0
                            ? Math.min(
                                (frameTime - state.lastFrameTime) / 1000000,
                                0.05
                            )
                            : 0;
                        state.lastFrameTime = frameTime;
                        const progress = 1 - Math.exp(-elapsed / 0.09);
                        state.x += (state.targetX - state.x) * progress;
                        state.y += (state.targetY - state.y) * progress;

                        if (Math.abs(state.targetX - state.x) < 0.1 &&
                            Math.abs(state.targetY - state.y) < 0.1) {
                            state.x = state.targetX;
                            state.y = state.targetY;
                            state.tickCallbackId = 0;
                            state.lastFrameTime = 0;
                            overlay.queue_repaint();
                            return false;
                        }

                        overlay.queue_repaint();
                        return true;
                    }
                );
            }
        }
    }

    _raiseWidgetRedOverlay(widget) {
        if (widget?._redOverlay?.get_parent() === widget)
            widget.set_child_above_sibling(widget._redOverlay, null);
    }

    _setWidgetVisibility(widget, visible, animate = true) {
        if (widget._visibilityAnimating &&
            widget._visibilityTarget === visible)
            return;
        if (!visible && !widget.visible)
            return;
        if (visible && widget.visible && widget.opacity === 255)
            return;

        widget.remove_all_transitions();
        const transitionId = ++widget._visibilityTransitionId;
        widget._imageTransitionId++;
        widget._visibilityTarget = visible;
        const duration = animate ? WIDGET_VISIBILITY_FADE_MS : 0;

        if (!duration) {
            widget.visible = visible;
            widget.opacity = visible ? 255 : 0;
            widget._visibilityAnimating = false;
            if (!visible)
                this._imageTicketByProfileId.delete(widget._profileId);
            return;
        }

        widget._visibilityAnimating = true;
        if (visible) {
            widget.visible = true;
            widget.opacity = 0;
        } else {
            for (const layer of widget._imageLayers || []) {
                if (!layer.visible)
                    continue;
                layer.remove_all_transitions();
                layer.ease({
                    opacity: 0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                });
            }
        }
        widget.ease({
            opacity: visible ? 255 : 0,
            duration,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: () => {
                if (widget._visibilityTransitionId !== transitionId)
                    return;
                widget.visible = visible;
                widget.opacity = visible ? 255 : 0;
                widget._visibilityAnimating = false;
                if (!visible) {
                    this._imageTicketByProfileId.delete(widget._profileId);
                    for (const layer of widget._imageLayers || []) {
                        layer.visible = false;
                        layer.opacity = 0;
                    }
                }
            },
        });
    }

    _getImageTicket(path) {
        return GLib.canonicalize_filename(path, null);
    }

    _getReservedImageTickets(excludedWidget) {
        const tickets = new Set();
        const widgets = new Set([
            ...this._widgetByProfileId.values(),
            ...this._pendingWidgetRemovals,
        ]);

        for (const widget of widgets) {
            if (widget === excludedWidget)
                continue;
            const profile = this._profileById.get(widget._profileId);
            if (!widget.visible && profile?.visible === false)
                continue;

            const currentTicket = this._imageTicketByProfileId.get(
                widget._profileId
            );
            if (currentTicket)
                tickets.add(currentTicket);

            for (const layer of widget._imageLayers || []) {
                if (layer.visible && layer._imageTicket)
                    tickets.add(layer._imageTicket);
            }
        }

        return tickets;
    }

    _fadeOutAndDestroyWidget(widget) {
        if (!widget.visible) {
            this._imageTicketByProfileId.delete(widget._profileId);
            widget.destroy();
            return;
        }

        widget.remove_all_transitions();
        const transitionId = ++widget._visibilityTransitionId;
        widget._visibilityTarget = false;
        widget._visibilityAnimating = true;
        this._pendingWidgetRemovals.add(widget);
        widget.ease({
            opacity: 0,
            duration: WIDGET_VISIBILITY_FADE_MS,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: () => {
                if (widget._visibilityTransitionId !== transitionId)
                    return;
                this._pendingWidgetRemovals.delete(widget);
                this._imageTicketByProfileId.delete(widget._profileId);
                widget.visible = false;
                widget._visibilityAnimating = false;
                widget.destroy();
            },
        });
    }

    _scheduleProfileRefresh(profile, elapsedSeconds = null) {
        // Schedule the next refresh for `profile`, with optional adjustment
        // if `elapsedSeconds` (time since last real update) is known.
        const id = profile.id;
        if (this._timeoutIds.has(id)) {
            GLib.Source.remove(this._timeoutIds.get(id));
            this._timeoutIds.delete(id);
        }

        const interval = Math.max(5, profile.widgetTimeout || 60);

        // If we know how much time has passed since the last update, adjust
        // the next trigger so we maintain a consistent cycle from the last
        // real update time rather than always adding a full interval.
        let delay;
        if (elapsedSeconds !== null && elapsedSeconds >= 0) {
            delay = Math.max(5, interval - elapsedSeconds);
        } else if (profile.timeLastUpdate > 0) {
            const passed = Math.floor(Date.now() / 1000) - profile.timeLastUpdate;
            delay = Math.max(5, interval - Math.min(passed, interval));
        } else {
            delay = interval;
        }

        const timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
            const current = this._profileById.get(id);
            if (!current) {
                this._timeoutIds.delete(id);
                return GLib.SOURCE_REMOVE;
            }
            this._refreshProfile(current, false);
            this._scheduleProfileRefresh(current);
            return GLib.SOURCE_REMOVE;
        });
        this._timeoutIds.set(id, timeoutId);
    }

    // Apply current layout and visibility, then choose or scan for an image.
    _refreshProfile(profile, force = false) {
        const widget = this._widgetByProfileId.get(profile.id);
        if (!widget) return;

        if (profile.visible === false)
            this._setWidgetVisibility(widget, false);
        this._applyWidgetLayout(widget, profile);
        this._selectRandomImage(profile, force);
    }

    // Compute the widget dimensions and position from its profile settings.
    _applyWidgetLayout(widget, profile) {
        const aspectRatio = Math.max(0.25, profile.widgetAspectRatio || 1.0);
        const rawSize = Math.max(20, profile.widgetSize || 200);
        const width = rawSize * Math.sqrt(aspectRatio);
        const height = rawSize / Math.sqrt(aspectRatio);
        const x = Math.max(0, profile.widgetPositionX || 0);
        const y = Math.max(0, profile.widgetPositionY || 0);
        widget.set_width(width);
        widget.set_height(height);
        widget.set_position(x, y);
        widget._redOverlay.set_size(width, height);
        widget._redOverlay.set_position(0, 0);
        widget._redOverlay.queue_repaint();
        for (const layer of widget._imageLayers || []) {
            layer.set_size(width, height);
            layer.set_position(0, 0);
        }
        this._raiseWidgetRedOverlay(widget);
    }

    _getWidgetRenderSize(widget, profile) {
        const aspectRatio = Math.max(0.25, profile.widgetAspectRatio || 1.0);
        const rawSize = Math.max(20, profile.widgetSize || 200);
        let resourceScale = 1;
        try {
            resourceScale = Number(widget.get_resource_scale?.()) || 1;
        } catch (error) {
            resourceScale = 1;
        }

        resourceScale = Math.max(1, Math.min(3, resourceScale));
        const overscan = 1.15;
        const width = Math.ceil(
            rawSize * Math.sqrt(aspectRatio) * resourceScale * overscan
        );
        const height = Math.ceil(
            rawSize / Math.sqrt(aspectRatio) * resourceScale * overscan
        );
        return {
            width: Math.min(4096, width),
            height: Math.min(4096, height),
        };
    }

    _getCoverDecodeSize(width, height, sourceWidth, sourceHeight, orientation) {
        const rotated = orientation >= 5 && orientation <= 8;
        const orientedWidth = rotated ? sourceHeight : sourceWidth;
        const orientedHeight = rotated ? sourceWidth : sourceHeight;
        const scale = Math.min(1, Math.max(
            width / orientedWidth,
            height / orientedHeight
        ));
        let targetWidth = Math.ceil(orientedWidth * scale);
        let targetHeight = Math.ceil(orientedHeight * scale);
        const maxDimension = 8192;
        const maxPixels = 32 * 1024 * 1024;
        const limitScale = Math.min(
            1,
            maxDimension / Math.max(targetWidth, targetHeight),
            Math.sqrt(maxPixels / (targetWidth * targetHeight))
        );
        targetWidth = Math.max(1, Math.floor(targetWidth * limitScale));
        targetHeight = Math.max(1, Math.floor(targetHeight * limitScale));
        return rotated
            ? { width: targetHeight, height: targetWidth }
            : { width: targetWidth, height: targetHeight };
    }

    _showWidgetLoadingIndicator(widget, width, height, radiusPx, imagePath = '') {
        widget.set_style(`
            background-image: none;
            background-color: transparent;
            border-radius: ${radiusPx}px;
        `);
        if (imagePath) {
            const preview = new St.Widget();
            preview.set_style(`
                background-image: url("${Gio.File.new_for_path(imagePath).get_uri()}");
                background-size: cover;
                background-repeat: no-repeat;
                background-position: center;
                border-radius: ${radiusPx}px;
            `);
            preview.add_effect_with_name('loading-blur', new Shell.BlurEffect({
                brightness: 0.6,
                mode: Shell.BlurMode.ACTOR,
                radius: 8,
            }));
            preview.opacity = /\.jpe?g$/i.test(imagePath) ? 0 : 255;
            widget.add_child(preview);
            widget._loadingPreview = preview;
            widget._loadingPreviewPath = imagePath;
            widget._loadingPreviewWidth = width;
            widget._loadingPreviewHeight = height;
            this._setLoadingPreviewOrientation(preview, width, height, 1);
        }
        const loadingBox = new St.Widget({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            layout_manager: new Clutter.BinLayout(),
        });
        loadingBox.set_size(width, height);
        loadingBox.set_position(0, 0);
        const spinner = new St.Widget({
            content: new St.SpinnerContent(),
            width: 32,
            height: 32,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        spinner.set_style('color: white;');
        loadingBox.add_child(spinner);
        widget.add_child(loadingBox);
        widget._loadingBox = loadingBox;
        this._raiseWidgetRedOverlay(widget);
    }

    _setLoadingPreviewOrientation(preview, width, height, orientation) {
        const rotated = orientation >= 5 && orientation <= 8;
        const previewWidth = rotated ? height : width;
        const previewHeight = rotated ? width : height;
        const flipX = [2, 5, 7].includes(orientation);
        const flipY = orientation === 4;
        const rotation = ({
            3: 180,
            5: -90,
            6: 90,
            7: 90,
            8: -90,
        })[orientation] || 0;

        preview.set_size(previewWidth, previewHeight);
        preview.set_anchor_point(previewWidth / 2, previewHeight / 2);
        preview.set_position(width / 2, height / 2);
        preview.set_scale(flipX ? -1 : 1, flipY ? -1 : 1);
        preview.set_rotation_angle(Clutter.RotateAxis.Z_AXIS, rotation);
    }

    _updateLoadingPreviewOrientation(path, orientation) {
        for (const profile of this._profiles) {
            if (profile.currentImagePath !== path)
                continue;
            const widget = this._widgetByProfileId.get(profile.id);
            if (!widget || widget._loadingPreviewPath !== path)
                continue;
            this._setLoadingPreviewOrientation(
                widget._loadingPreview,
                widget._loadingPreviewWidth,
                widget._loadingPreviewHeight,
                orientation
            );
            widget._loadingPreview.opacity = 255;
        }
    }

    _selectRandomImage(profile, force = false, preserveCurrent = false) {
        // Select a random image for `profile` from the cachedFiles (or
        // rescan the folder if needed). Updates `profile.currentImagePath`.
        const widget = this._widgetByProfileId.get(profile.id);
        if (!widget) return;

        if (profile.visible === false) {
            this._setWidgetVisibility(widget, false);
            return;
        }

        const folderPath = profile.imagePath || '';
        if (folderPath === '') {
            widget._startupFadePending = false;
            this._imageTicketByProfileId.delete(profile.id);
            profile.currentImagePath = '';
            profile._statusMessage = _('Add a path\nto folder with images');
            this._updateWidgetAppearance(widget, profile);
            return;
        }

        const folder = Gio.File.new_for_path(folderPath);
        if (!folder.query_exists(null)) {
            widget._startupFadePending = false;
            this._imageTicketByProfileId.delete(profile.id);
            profile.currentImagePath = '';
            profile._statusMessage = _('Folder not found');
            this._updateWidgetAppearance(widget, profile);
            return;
        }

        let fileNames = profile.cachedFiles || [];
        const shouldRescan = force ||
            profile.requiresRescan ||
            profile.cachedFolderPath !== folderPath;
        const scanJob = this._scanJobs.get(profile.id);
        const hasStaleFolderCache = scanJob?.folderPath === folderPath &&
            scanJob.cacheLoaded &&
            profile.cachedFolderPath === folderPath;
        if (shouldRescan && !hasStaleFolderCache) {
            this._imageTicketByProfileId.delete(profile.id);
            this._startImageScan(profile, folderPath);
            profile.currentImagePath = '';
            profile._statusMessage = _('Scanning folder...');
            this._updateWidgetAppearance(widget, profile);
            return;
        }

        if (fileNames.length === 0) {
            widget._startupFadePending = false;
            this._imageTicketByProfileId.delete(profile.id);
            profile.currentImagePath = '';
            profile.timeLastUpdate = 0;
            profile._statusMessage = _('No images found in this folder');
            this._updateWidgetAppearance(widget, profile);
            return;
        }

        const reservedTickets = this._getReservedImageTickets(widget);
        const candidateFiles = fileNames.filter(fileName => {
            const imagePath = GLib.build_filenamev([folderPath, fileName]);
            return !reservedTickets.has(this._getImageTicket(imagePath));
        });

        if (preserveCurrent && profile.currentImagePath) {
            const currentTicket = this._getImageTicket(profile.currentImagePath);
            const currentFileIsAvailable = fileNames.some(fileName =>
                this._getImageTicket(
                    GLib.build_filenamev([folderPath, fileName])
                ) === currentTicket
            );
            if (currentFileIsAvailable && !reservedTickets.has(currentTicket)) {
                this._imageTicketByProfileId.set(profile.id, currentTicket);
                profile._statusMessage = '';
                this._updateWidgetAppearance(widget, profile);
                return;
            }
        }

        if (candidateFiles.length === 0) {
            widget._startupFadePending = false;
            this._imageTicketByProfileId.delete(profile.id);
            profile.currentImagePath = '';
            profile._statusMessage = _(
                'All images in this folder are currently shown in other frames'
            );
            this._updateWidgetAppearance(widget, profile);
            return;
        }

        const randomIndex = Math.floor(Math.random() * candidateFiles.length);
        const randomFile = candidateFiles[randomIndex];
        profile.currentImagePath = GLib.build_filenamev([folderPath, randomFile]);
        this._imageTicketByProfileId.set(
            profile.id,
            this._getImageTicket(profile.currentImagePath)
        );
        profile.timeLastUpdate = Math.floor(Date.now() / 1000);
        profile._statusMessage = '';
        this._updateWidgetAppearance(widget, profile);
    }

    // Scan in small batches so large image folders leave time for shell redraws.
    _closeImageEnumerator(enumerator) {
        enumerator.close_async(
            GLib.PRIORITY_DEFAULT,
            null,
            (fileEnumerator, result) => {
                try {
                    fileEnumerator.close_finish(result);
                } catch (error) {
                    debugWarn(`Unable to close image folder enumerator: ${error}`);
                }
            }
        );
    }

    _cancelImageScan(job) {
        if (job.id) {
            GLib.Source.remove(job.id);
            job.id = 0;
        }
        job.cancellable.cancel();
        if (job.enumerator) {
            const enumerator = job.enumerator;
            job.enumerator = null;
            this._closeImageEnumerator(enumerator);
        }
    }

    _getFolderScanCacheFile(folderPath) {
        const canonicalPath = GLib.canonicalize_filename(folderPath, null);
        const checksum = GLib.compute_checksum_for_string(
            GLib.ChecksumType.SHA256,
            canonicalPath,
            -1
        );
        return Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            `picture-desktop-widget-remake-folder-${checksum}.json`,
        ]));
    }

    _loadFolderScanCache(job, isCurrentJob) {
        job.cacheFile.load_contents_async(
            job.cancellable,
            (cacheFile, result) => {
                if (!isCurrentJob())
                    return;

                let contents;
                try {
                    [, contents] = cacheFile.load_contents_finish(result);
                } catch (error) {
                    if (!error.matches(
                        Gio.IOErrorEnum,
                        Gio.IOErrorEnum.NOT_FOUND
                    )) {
                        debugWarn(
                            `Unable to read image folder cache for ${job.folderPath}: ${error}`
                        );
                    }
                    return;
                }

                let cache;
                try {
                    cache = JSON.parse(new TextDecoder().decode(contents));
                } catch (error) {
                    debugWarn(
                        `Unable to parse image folder cache for ${job.folderPath}: ${error}`
                    );
                    return;
                }

                const canonicalPath = GLib.canonicalize_filename(
                    job.folderPath,
                    null
                );
                const validCache = cache !== null &&
                    typeof cache === 'object' &&
                    cache.version === 1 &&
                    cache.folderPath === canonicalPath &&
                    Array.isArray(cache.fileNames) &&
                    cache.fileNames.length <= MAX_SCAN_FILES &&
                    cache.fileNames.every(fileName =>
                        typeof fileName === 'string' &&
                        fileName.length > 0 &&
                        !fileName.startsWith('/') &&
                        !fileName.split('/').some(part => part === '..')
                    );
                if (!validCache) {
                    debugWarn(
                        `Ignoring invalid image folder cache for ${job.folderPath}`
                    );
                    return;
                }

                const profile = this._profileById.get(job.profileId);
                if (!profile || profile.imagePath !== job.folderPath)
                    return;

                job.cacheLoaded = true;
                profile.cachedFiles = cache.fileNames;
                profile.cachedFolderPath = job.folderPath;
                this._selectRandomImage(profile, false);
            }
        );
    }

    _saveFolderScanCache(job) {
        const cache = {
            version: 1,
            folderPath: GLib.canonicalize_filename(job.folderPath, null),
            fileNames: job.fileNames,
        };
        const contents = new TextEncoder().encode(JSON.stringify(cache));
        job.cacheFile.replace_contents_async(
            contents,
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            null,
            (cacheFile, result) => {
                try {
                    cacheFile.replace_contents_finish(result);
                } catch (error) {
                    debugWarn(
                        `Unable to save image folder cache for ${job.folderPath}: ${error}`
                    );
                }
            }
        );
    }

    _startImageScan(profile, folderPath) {
        const previousJob = this._scanJobs.get(profile.id);
        if (previousJob?.folderPath === folderPath)
            return;
        if (previousJob) {
            this._cancelImageScan(previousJob);
            this._scanJobs.delete(profile.id);
        }

        const job = {
            profileId: profile.id,
            folderPath,
            fileNames: [],
            directories: [{
                file: Gio.File.new_for_path(folderPath),
                relativeBase: '',
                depth: 0,
            }],
            enumerator: null,
            id: 0,
            cancellable: new Gio.Cancellable(),
            cacheFile: this._getFolderScanCacheFile(folderPath),
            cacheLoaded: false,
            cacheable: true,
        };
        this._scanJobs.set(profile.id, job);

        const isCurrentJob = () =>
            this._scanJobs.get(profile.id) === job &&
            !job.cancellable.is_cancelled();

        const finishScan = () => {
            if (!isCurrentJob())
                return;
            this._scanJobs.delete(profile.id);
            const current = this._profileById.get(profile.id);
            if (current && current.imagePath === folderPath) {
                current.cachedFiles = job.fileNames.sort();
                current.cachedFolderPath = folderPath;
                current.requiresRescan = false;
                if (job.cacheable)
                    this._saveFolderScanCache(job);
                this._selectRandomImage(current, false, true);
            }
        };

        const readNextBatch = () => {
            if (!isCurrentJob() || !job.enumerator)
                return;

            const enumerator = job.enumerator;
            enumerator.next_files_async(
                MAX_SCAN_ENTRIES_PER_BATCH,
                GLib.PRIORITY_LOW,
                job.cancellable,
                (fileEnumerator, result) => {
                    if (!isCurrentJob())
                        return;

                    let infos;
                    try {
                        infos = fileEnumerator.next_files_finish(result);
                    } catch (error) {
                        if (!job.cancellable.is_cancelled()) {
                            debugWarn(`Error scanning directory ${folderPath}: ${error}`);
                            job.directories = [];
                            job.cacheable = false;
                        }
                        job.enumerator = null;
                        this._closeImageEnumerator(fileEnumerator);
                        finishScan();
                        return;
                    }

                    if (infos.length === 0) {
                        job.enumerator = null;
                        this._closeImageEnumerator(fileEnumerator);
                        processNextDirectory();
                        return;
                    }

                    for (const info of infos) {
                        const childName = info.get_name();
                        if (SKIP_DOT_DIRS && childName.startsWith('.'))
                            continue;

                        const relative = job.relativeBase
                            ? `${job.relativeBase}/${childName}`
                            : childName;
                        const childFile = job.directoryFile.get_child(childName);
                        if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                            job.directories.push({
                                file: childFile,
                                relativeBase: relative,
                                depth: job.directoryDepth + 1,
                            });
                        } else if (SUPPORTED_IMAGE_EXTENSIONS.some(
                            ext => childName.toLowerCase().endsWith(ext)
                        )) {
                            job.fileNames.push(relative);
                        }
                    }

                    if (job.fileNames.length >= MAX_SCAN_FILES) {
                        job.directories = [];
                        job.enumerator = null;
                        this._closeImageEnumerator(fileEnumerator);
                        processNextDirectory();
                        return;
                    }

                    job.id = GLib.timeout_add(
                        GLib.PRIORITY_LOW,
                        SCAN_BATCH_DELAY_MS,
                        () => {
                            job.id = 0;
                            readNextBatch();
                            return GLib.SOURCE_REMOVE;
                        }
                    );
                }
            );
        };

        const processNextDirectory = () => {
            if (!isCurrentJob())
                return;

            let nextDirectory = job.directories.shift();
            while (nextDirectory &&
                   nextDirectory.depth >= MAX_SCAN_DEPTH) {
                nextDirectory = job.directories.shift();
            }
            if (!nextDirectory) {
                finishScan();
                return;
            }

            nextDirectory.file.enumerate_children_async(
                'standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_LOW,
                job.cancellable,
                (file, result) => {
                    if (!isCurrentJob()) {
                        try {
                            const enumerator =
                                file.enumerate_children_finish(result);
                            this._closeImageEnumerator(enumerator);
                        } catch (error) {
                            if (!job.cancellable.is_cancelled())
                                debugWarn(`Error scanning directory ${folderPath}: ${error}`);
                        }
                        return;
                    }

                    try {
                        job.enumerator = file.enumerate_children_finish(result);
                        job.relativeBase = nextDirectory.relativeBase;
                        job.directoryDepth = nextDirectory.depth;
                        job.directoryFile = nextDirectory.file;
                        readNextBatch();
                    } catch (error) {
                        if (!job.cancellable.is_cancelled()) {
                            debugWarn(`Error scanning directory ${folderPath}: ${error}`);
                            job.cacheable = false;
                            processNextDirectory();
                        }
                    }
                }
            );
        };

        job.id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            job.id = 0;
            processNextDirectory();
            return GLib.SOURCE_REMOVE;
        });
        this._loadFolderScanCache(job, isCurrentJob);
    }

    _updateWidgetAppearance(widget, profile) {
        // Apply sizing and update the widget's loading, empty, or image state.
        const radiusPercent = Math.max(0, profile.widgetCornerRadius || 0) / 100;
        const size = Math.max(20, profile.widgetSize || 200);
        const aspectRatio = Math.max(0.25, profile.widgetAspectRatio || 1.0);
        const width = size * Math.sqrt(aspectRatio);
        const height = size / Math.sqrt(aspectRatio);
        const radiusPx = radiusPercent * Math.min(width, height) / 2;

        // Remove transient empty/loading content before rebuilding the state.
        if (widget._emptyStateBox) {
            widget._emptyStateBox.destroy();
            widget._emptyStateBox = null;
            widget._label = null;
        } else if (widget._label) {
            widget._label.destroy();
            widget._label = null;
        }
        if (widget._loadingBox) {
            widget._loadingBox.destroy();
            widget._loadingBox = null;
        }
        if (widget._loadingPreview) {
            widget._loadingPreview.destroy();
            widget._loadingPreview = null;
            widget._loadingPreviewPath = '';
        }

        if (profile.visible === false) {
            this._setWidgetVisibility(widget, false);
            return;
        }

        const wasHidden = !widget.visible ||
            (widget._visibilityAnimating && !widget._visibilityTarget);
        this._setWidgetVisibility(widget, true);

        if (profile.currentImagePath === '') {
            for (const layer of widget._imageLayers || []) {
                layer.remove_all_transitions();
                layer.visible = false;
                layer.opacity = 0;
                layer._imageTicket = '';
            }
            widget._activeImageLayer = -1;
            widget._displayedImagePath = '';
            if (profile._statusMessage === _('Scanning folder...')) {
                this._showWidgetLoadingIndicator(
                    widget,
                    width,
                    height,
                    radiusPx
                );
                return;
            }
            widget.set_style(`
                background-image: none;
                background-color: rgba(24, 24, 24, 1);
                border-radius: ${radiusPx}px;
            `);

            const msg = profile._statusMessage ||
                (profile.imagePath
                    ? _('No images found in this folder')
                    : _('Add a path\nto folder with images'));
            const emptyStateBox = new St.Widget({
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.FILL,
                layout_manager: new Clutter.BinLayout(),
            });
            emptyStateBox.set_size(width, height);
            emptyStateBox.set_position(0, 0);
            const label = new St.Label({
                text: msg,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
            });
            label.set_style(`
                color: white;
                font-size: ${Math.max(10, Math.min(width, height) / 18)}px;
                text-align: center;
            `);
            emptyStateBox.add_child(label);
            widget.add_child(emptyStateBox);
            widget._emptyStateBox = emptyStateBox;
            widget._label = label;
            this._raiseWidgetRedOverlay(widget);
        } else {
            const { width: renderWidth, height: renderHeight } =
                this._getWidgetRenderSize(widget, profile);
            const displayPath = this._getDisplayImagePath(
                profile.currentImagePath,
                renderWidth,
                renderHeight
            );
            if (!displayPath) {
                if (widget._activeImageLayer < 0) {
                    this._showWidgetLoadingIndicator(
                        widget,
                        width,
                        height,
                        radiusPx,
                        profile.currentImagePath
                    );
                }
                return;
            }
            const imageUri = Gio.File.new_for_path(
                displayPath
            ).get_uri();
            const layers = widget._imageLayers;
            if (!layers)
                return;

            if (widget._startupFadePending) {
                widget.remove_all_transitions();
                widget._visibilityAnimating = false;
                widget.opacity = 0;
                this._setWidgetVisibility(widget, true);
                widget._startupFadePending = false;
            }

            widget.set_style(`
                background-color: transparent;
                border-radius: ${radiusPx}px;
            `);

            const imageChanged = widget._displayedImagePath !== displayPath;
            const firstImage = widget._activeImageLayer < 0;
            if (!imageChanged && !firstImage) {
                const activeLayer = layers[widget._activeImageLayer];
                activeLayer.set_style(`
                    background-image: url("${imageUri}");
                    background-size: cover;
                    background-repeat: no-repeat;
                    background-position: center;
                    border-radius: ${radiusPx}px;
                `);
                if (wasHidden) {
                    activeLayer.remove_all_transitions();
                    activeLayer.visible = true;
                    activeLayer.opacity = 0;
                    activeLayer.ease({
                        opacity: 255,
                        duration: WIDGET_VISIBILITY_FADE_MS,
                        mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                    });
                }
                activeLayer._imageTicket =
                    this._getImageTicket(profile.currentImagePath);
                return;
            }

            const nextLayerIndex = firstImage || wasHidden
                ? (firstImage ? 0 : widget._activeImageLayer)
                : 1 - widget._activeImageLayer;
            const nextLayer = layers[nextLayerIndex];
            const oldLayer = firstImage || wasHidden
                ? null
                : layers[widget._activeImageLayer];
            const transitionId = ++widget._imageTransitionId;
            const fadeDuration = firstImage
                ? WIDGET_VISIBILITY_FADE_MS
                : Math.min(
                    Math.max(0, profile.fadeDuration ?? 700),
                    Math.max(0, (profile.widgetTimeout || 60) * 500)
                );
            const reducedMotion = isReducedMotionEnabled();
            const animate = fadeDuration > 0 && (firstImage || !reducedMotion);

            for (const layer of layers)
                layer.remove_all_transitions();

            nextLayer.set_style(`
                background-image: url("${imageUri}");
                background-size: cover;
                background-repeat: no-repeat;
                background-position: center;
                border-radius: ${radiusPx}px;
            `);
            nextLayer.visible = true;
            nextLayer.opacity = animate ? 0 : 255;
            nextLayer._imageTicket =
                this._getImageTicket(profile.currentImagePath);

            if (oldLayer) {
                oldLayer.opacity = animate ? 255 : 0;
                oldLayer.visible = animate;
                if (!animate)
                    oldLayer._imageTicket = '';
            }

            widget._activeImageLayer = nextLayerIndex;
            widget._displayedImagePath = displayPath;

            if (animate) {
                nextLayer.ease({
                    opacity: 255,
                    duration: fadeDuration,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                });
                if (oldLayer) {
                    oldLayer.ease({
                        opacity: 0,
                        duration: fadeDuration,
                        mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                        onComplete: () => {
                            if (widget._imageTransitionId !== transitionId)
                                return;
                            oldLayer.visible = false;
                            oldLayer._imageTicket = '';
                        },
                    });
                }
            }
        }
    }

    // Read the EXIF orientation tag from JPEG bytes loaded asynchronously.
    _readJpegOrientation(contents) {
        if (contents.length < 12 || contents[0] !== 0xff || contents[1] !== 0xd8)
            return 1;

        const readUint16 = (data, offset, littleEndian) => littleEndian
            ? data[offset] | (data[offset + 1] << 8)
            : (data[offset] << 8) | data[offset + 1];
        const readUint32 = (data, offset, littleEndian) => littleEndian
            ? (data[offset] |
               (data[offset + 1] << 8) |
               (data[offset + 2] << 16) |
               (data[offset + 3] << 24)) >>> 0
            : ((data[offset] << 24) |
               (data[offset + 1] << 16) |
               (data[offset + 2] << 8) |
               data[offset + 3]) >>> 0;

        let offset = 2;
        while (offset + 4 <= contents.length) {
            if (contents[offset] !== 0xff)
                break;
            const marker = contents[offset + 1];
            if (marker === 0xda || marker === 0xd9)
                break;
            const segmentLength = (contents[offset + 2] << 8) |
                                  contents[offset + 3];
            if (segmentLength < 2 || offset + 2 + segmentLength > contents.length)
                break;

            if (marker === 0xe1 && segmentLength >= 8 &&
                contents[offset + 4] === 0x45 &&
                contents[offset + 5] === 0x78 &&
                contents[offset + 6] === 0x69 &&
                contents[offset + 7] === 0x66 &&
                contents[offset + 8] === 0x00 &&
                contents[offset + 9] === 0x00) {
                const tiff = offset + 10;
                const littleEndian = contents[tiff] === 0x49 && contents[tiff + 1] === 0x49;
                if (!littleEndian &&
                    !(contents[tiff] === 0x4d && contents[tiff + 1] === 0x4d))
                    return 1;
                const ifdOffset = readUint32(contents, tiff + 4, littleEndian);
                const ifd = tiff + ifdOffset;
                if (ifd + 2 > contents.length)
                    return 1;
                const entryCount = readUint16(contents, ifd, littleEndian);
                for (let index = 0; index < entryCount; index++) {
                    const entry = ifd + 2 + index * 12;
                    if (entry + 12 > contents.length)
                        return 1;
                    if (readUint16(contents, entry, littleEndian) === 0x0112 &&
                        readUint16(contents, entry + 2, littleEndian) === 3)
                        return readUint16(contents, entry + 8, littleEndian);
                }
                return 1;
            }
            offset += 2 + segmentLength;
        }
        return 1;
    }

    // Apply the EXIF orientation transform to a decoded image.
    _transformImageOrientation(pixbuf, orientation) {
        switch (orientation) {
        case 2:
            return pixbuf.flip(true);
        case 3:
            return pixbuf.rotate_simple(GdkPixbuf.PixbufRotation.UPSIDEDOWN);
        case 4:
            return pixbuf.flip(false);
        case 5:
            return pixbuf.flip(true).rotate_simple(GdkPixbuf.PixbufRotation.COUNTERCLOCKWISE);
        case 6:
            return pixbuf.rotate_simple(GdkPixbuf.PixbufRotation.CLOCKWISE);
        case 7:
            return pixbuf.flip(true).rotate_simple(GdkPixbuf.PixbufRotation.CLOCKWISE);
        case 8:
            return pixbuf.rotate_simple(GdkPixbuf.PixbufRotation.COUNTERCLOCKWISE);
        default:
            return pixbuf;
        }
    }

    _finishImageProcessing(key, job, error = null) {
        if (this._imageProcessingJobs.get(key) !== job)
            return;
        this._imageProcessingJobs.delete(key);
        if (error && !job.cancellable.is_cancelled()) {
            debugWarn(`Unable to prepare resized image ${job.path}: ${error}`);
            this._displayImagePaths.set(key, job.path);
            this._refreshWidgetsForImagePath(job.path);
        }
    }

    _invalidateResizedImageCache() {
        for (const job of this._imageProcessingJobs.values())
            job.cancellable.cancel();
        this._imageProcessingJobs.clear();
        this._displayImagePaths.clear();
    }

    _refreshWidgetsForImagePath(path) {
        for (const profile of this._profiles) {
            if (profile.currentImagePath !== path)
                continue;
            const widget = this._widgetByProfileId.get(profile.id);
            if (widget)
                this._updateWidgetAppearance(widget, profile);
        }
    }

    _discardImageCacheFile(cacheFile) {
        cacheFile.delete_async(
            GLib.PRIORITY_LOW,
            null,
            (file, result) => {
                try {
                    file.delete_finish(result);
                } catch (error) {
                    if (!error.matches(
                        Gio.IOErrorEnum,
                        Gio.IOErrorEnum.NOT_FOUND
                    )) {
                        debugWarn(
                            `Unable to remove invalid resized image cache ${cacheFile.get_path()}: ${error}`
                        );
                    }
                }
            }
        );
    }

    _closeImageCacheStream(stream, cacheFile = null) {
        stream.close_async(
            GLib.PRIORITY_LOW,
            null,
            (outputStream, result) => {
                try {
                    outputStream.close_finish(result);
                } catch (error) {
                    debugWarn(`Unable to close resized image cache stream: ${error}`);
                }
                if (cacheFile)
                    this._discardImageCacheFile(cacheFile);
            }
        );
    }

    _saveResizedImageToCache(pixbuf, cacheFile, path, jobKey, job) {
        cacheFile.replace_async(
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            GLib.PRIORITY_LOW,
            job.cancellable,
            (file, result) => {
                if (this._imageProcessingJobs.get(jobKey) !== job) {
                    try {
                        this._closeImageCacheStream(file.replace_finish(result));
                    } catch (error) {
                        if (!job.cancellable.is_cancelled())
                            debugWarn(`Unable to create resized image cache: ${error}`);
                    }
                    return;
                }

                let outputStream;
                try {
                    outputStream = file.replace_finish(result);
                } catch (error) {
                    this._finishImageProcessing(jobKey, job, error);
                    return;
                }

                try {
                    pixbuf.save_to_streamv_async(
                        outputStream,
                        'png',
                        [],
                        [],
                        job.cancellable,
                        (image, saveResult) => {
                            if (this._imageProcessingJobs.get(jobKey) !== job) {
                                this._closeImageCacheStream(outputStream);
                                return;
                            }

                            try {
                                if (!GdkPixbuf.Pixbuf.save_to_stream_finish(
                                    saveResult
                                )) {
                                    throw new Error(
                                        'GdkPixbuf did not finish saving the rendition'
                                    );
                                }
                            } catch (error) {
                                this._closeImageCacheStream(
                                    outputStream,
                                    cacheFile
                                );
                                this._finishImageProcessing(
                                    jobKey,
                                    job,
                                    error
                                );
                                return;
                            }

                            outputStream.close_async(
                                GLib.PRIORITY_LOW,
                                job.cancellable,
                                (stream, closeResult) => {
                                    try {
                                        stream.close_finish(closeResult);
                                        if (this._imageProcessingJobs.get(jobKey) !== job)
                                            return;
                                        this._displayImagePaths.set(
                                            jobKey,
                                            cacheFile.get_path()
                                        );
                                        this._finishImageProcessing(jobKey, job);
                                        this._refreshWidgetsForImagePath(path);
                                    } catch (error) {
                                        this._discardImageCacheFile(cacheFile);
                                        this._finishImageProcessing(
                                            jobKey,
                                            job,
                                            error
                                        );
                                    }
                                }
                            );
                        }
                    );
                } catch (error) {
                    this._closeImageCacheStream(outputStream, cacheFile);
                    this._finishImageProcessing(jobKey, job, error);
                }
            }
        );
    }

    _startResizedImageProcessing(path, width, height) {
        const canonicalPath = GLib.canonicalize_filename(path, null);
        const jobKey = `${canonicalPath}|${width}x${height}`;
        if (this._imageProcessingJobs.has(jobKey))
            return;

        const job = {
            cancellable: new Gio.Cancellable(),
            path,
            width,
            height,
        };
        this._imageProcessingJobs.set(jobKey, job);
        const sourceFile = Gio.File.new_for_path(path);

        sourceFile.query_info_async(
            'standard::size,time::modified,time::modified-usec',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_LOW,
            job.cancellable,
            (file, result) => {
                if (this._imageProcessingJobs.get(jobKey) !== job)
                    return;

                let cacheFile;
                try {
                    const info = file.query_info_finish(result);
                    const sourceVersion = [
                        canonicalPath,
                        info.get_attribute_uint64('standard::size'),
                        info.get_attribute_uint32('time::modified'),
                        info.get_attribute_uint32('time::modified-usec'),
                        'cover-v2',
                        `${width}x${height}`,
                    ].join('|');
                    const cacheName = GLib.compute_checksum_for_string(
                        GLib.ChecksumType.SHA256,
                        sourceVersion,
                        -1
                    );
                    cacheFile = Gio.File.new_for_path(GLib.build_filenamev([
                        GLib.get_user_cache_dir(),
                        `picture-desktop-widget-remake-rendition-${cacheName}.png`,
                    ]));
                } catch (error) {
                    this._finishImageProcessing(jobKey, job, error);
                    return;
                }

                if (cacheFile.query_exists(null)) {
                    try {
                        const cacheInfo = cacheFile.query_info(
                            'standard::size',
                            Gio.FileQueryInfoFlags.NONE,
                            null
                        );
                        if (cacheInfo.get_size() > 0) {
                            this._displayImagePaths.set(
                                jobKey,
                                cacheFile.get_path()
                            );
                            this._finishImageProcessing(jobKey, job);
                            this._refreshWidgetsForImagePath(path);
                            return;
                        }
                        cacheFile.delete(null);
                    } catch (error) {
                        if (!error.matches(
                            Gio.IOErrorEnum,
                            Gio.IOErrorEnum.NOT_FOUND
                        )) {
                            debugWarn(
                                `Unable to validate resized image cache ${cacheFile.get_path()}: ${error}`
                            );
                        }
                    }
                }

                GdkPixbuf.Pixbuf.get_file_info_async(
                    path,
                    job.cancellable,
                    (_imageFile, imageInfoResult) => {
                        if (this._imageProcessingJobs.get(jobKey) !== job)
                            return;

                        let sourceWidth;
                        let sourceHeight;
                        try {
                            [, sourceWidth, sourceHeight] =
                                GdkPixbuf.Pixbuf.get_file_info_finish(
                                    imageInfoResult
                                );
                            if (!sourceWidth || !sourceHeight)
                                throw new Error(
                                    'Unable to determine image dimensions'
                                );
                        } catch (error) {
                            this._finishImageProcessing(jobKey, job, error);
                            return;
                        }

                        if (/\.jpe?g$/i.test(path)) {
                            sourceFile.read_async(
                                GLib.PRIORITY_HIGH,
                                job.cancellable,
                                (file, readResult) => {
                                    let inputStream;
                                    try {
                                        inputStream = file.read_finish(readResult);
                                    } catch (error) {
                                        if (!job.cancellable.is_cancelled()) {
                                            debugWarn(
                                                `Unable to read JPEG orientation header for ${path}: ${error}`
                                            );
                                        }
                                        return;
                                    }
                                    if (this._imageProcessingJobs.get(jobKey) !== job) {
                                        inputStream.close_async(
                                            GLib.PRIORITY_LOW,
                                            null,
                                            (fileStream, closeResult) => {
                                                try {
                                                    fileStream.close_finish(
                                                        closeResult
                                                    );
                                                } catch (error) {
                                                    debugWarn(
                                                        `Unable to close JPEG orientation stream for ${path}: ${error}`
                                                    );
                                                }
                                            }
                                        );
                                        return;
                                    }

                                    inputStream.read_bytes_async(
                                        256 * 1024,
                                        GLib.PRIORITY_HIGH,
                                        job.cancellable,
                                        (stream, bytesResult) => {
                                            try {
                                                const header =
                                                    stream.read_bytes_finish(bytesResult);
                                                this._updateLoadingPreviewOrientation(
                                                    path,
                                                    this._readJpegOrientation(
                                                        header.get_data()
                                                    )
                                                );
                                            } catch (error) {
                                                if (!job.cancellable.is_cancelled()) {
                                                    debugWarn(
                                                        `Unable to parse JPEG orientation header for ${path}: ${error}`
                                                    );
                                                }
                                            }

                                            inputStream.close_async(
                                                GLib.PRIORITY_LOW,
                                                null,
                                                (fileStream, closeResult) => {
                                                    try {
                                                        fileStream.close_finish(
                                                            closeResult
                                                        );
                                                    } catch (error) {
                                                        debugWarn(
                                                            `Unable to close JPEG orientation stream for ${path}: ${error}`
                                                        );
                                                    }
                                                }
                                            );
                                        }
                                    );
                                }
                            );
                        }

                        sourceFile.load_contents_async(
                            job.cancellable,
                            (imageFile, loadResult) => {
                                if (this._imageProcessingJobs.get(jobKey) !== job)
                                    return;

                                let contents;
                                let orientation = 1;
                                try {
                                    [, contents] =
                                        imageFile.load_contents_finish(loadResult);
                                    if (/\.jpe?g$/i.test(path))
                                        orientation = this._readJpegOrientation(contents);
                                    this._updateLoadingPreviewOrientation(
                                        path,
                                        orientation
                                    );
                                } catch (error) {
                                    this._finishImageProcessing(
                                        jobKey,
                                        job,
                                        error
                                    );
                                    return;
                                }

                                const decodeSize = this._getCoverDecodeSize(
                                    width,
                                    height,
                                    sourceWidth,
                                    sourceHeight,
                                    orientation
                                );
                                const stream = Gio.MemoryInputStream.new_from_bytes(
                                    new GLib.Bytes(contents)
                                );
                                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                                    stream,
                                    decodeSize.width,
                                    decodeSize.height,
                                    true,
                                    job.cancellable,
                                    (_inputStream, decodeResult) => {
                                        if (this._imageProcessingJobs.get(jobKey) !== job)
                                            return;

                                        try {
                                            const decoded =
                                                GdkPixbuf.Pixbuf.new_from_stream_finish(
                                                    decodeResult
                                                );
                                            const corrected =
                                                this._transformImageOrientation(
                                                    decoded,
                                                    orientation
                                                );
                                            this._saveResizedImageToCache(
                                                corrected,
                                                cacheFile,
                                                path,
                                                jobKey,
                                                job
                                            );
                                        } catch (error) {
                                            this._finishImageProcessing(
                                                jobKey,
                                                job,
                                                error
                                            );
                                        }
                                    }
                                );
                            }
                        );
                    }
                );
            }
        );
    }

    // Return only a size-appropriate cached rendition, never the original file.
    _getDisplayImagePath(path, width, height) {
        const jobKey =
            `${GLib.canonicalize_filename(path, null)}|${width}x${height}`;
        if (this._displayImagePaths.has(jobKey))
            return this._displayImagePaths.get(jobKey);
        this._startResizedImageProcessing(path, width, height);
        return null;
    }

    _reloadProfiles = () => {
        // Reload profiles from GSettings and reconcile with in-memory state.
        // This preserves runtime-only fields (currentImagePath, cachedFiles,
        // etc.) by merging them back into incoming profiles.
        if (this._reloadingProfiles) return;
        this._reloadingProfiles = true;

        try {
            const incoming = this._normalizeProfiles(this._loadProfiles());
            const incomingIds = new Set(incoming.map(p => p.id));
            const existingIds = new Set(this._profiles.map(p => p.id));
            const existingById = new Map(this._profiles.map(p => [p.id, p]));

            // Remove profiles that no longer exist
            for (const id of existingIds) {
                if (!incomingIds.has(id)) {
                    const scanJob = this._scanJobs.get(id);
                    if (scanJob) {
                        this._cancelImageScan(scanJob);
                        this._scanJobs.delete(id);
                    }
                    const widget = this._widgetByProfileId.get(id);
                    if (widget)
                        this._fadeOutAndDestroyWidget(widget);
                    this._widgetByProfileId.delete(id);

                    const tid = this._timeoutIds.get(id);
                    if (tid) GLib.Source.remove(tid);
                    this._timeoutIds.delete(id);
                    // Remove any directory monitor for the deleted profile
                    this._removeDirMonitor(id);
                }
            }

            // Create or update profiles
            for (let i = 0; i < incoming.length; i++) {
                const profile = incoming[i];
                const existing = existingById.get(profile.id);

                if (!existing) {
                    // Brand new profile
                    this._createWidget(profile);
                    this._refreshProfile(profile, true);
                    this._installDirMonitor(profile);
                    this._scheduleProfileRefresh(profile);
                    continue;
                }

                // Detect what actually changed
                const imagePathChanged = existing.imagePath !== profile.imagePath;
                const timeoutChanged = existing.widgetTimeout !== profile.widgetTimeout;
                const layoutChanged =
                    existing.widgetSize !== profile.widgetSize ||
                    existing.widgetPositionX !== profile.widgetPositionX ||
                    existing.widgetPositionY !== profile.widgetPositionY ||
                    existing.widgetAspectRatio !== profile.widgetAspectRatio ||
                    existing.widgetCornerRadius !== profile.widgetCornerRadius;
                const visibilityChanged = existing.visible !== profile.visible;
                const nameChanged = existing.name !== profile.name;

                const runtimeState = {
                    currentImagePath: existing.currentImagePath,
                    cachedFiles: existing.cachedFiles,
                    cachedFolderPath: existing.cachedFolderPath,
                    timeLastUpdate: existing.timeLastUpdate,
                    requiresRescan: existing.requiresRescan,
                    _statusMessage: existing._statusMessage,
                };

                // If the image path changed, remove any existing directory monitor
                if (imagePathChanged) {
                    this._removeDirMonitor(profile.id);
                }

                // Merge incoming values into the existing (preserving in-memory ref)
                // so that mutations from _refreshProfile/_selectRandomImage are kept
                Object.assign(existing, profile);
                if (imagePathChanged) {
                    // A folder change invalidates the old folder's runtime state.
                    existing.currentImagePath = '';
                    existing.cachedFiles = [];
                    existing.cachedFolderPath = '';
                    existing.timeLastUpdate = 0;
                } else {
                    Object.assign(existing, runtimeState);
                }

                // Install directory monitor for the new path if it changed
                if (imagePathChanged) {
                    this._installDirMonitor(existing);
                }

                if (!imagePathChanged) {
                    existing.requiresRescan = runtimeState.requiresRescan;
                } else {
                    existing.requiresRescan = true;
                }

                const widget = this._widgetByProfileId.get(profile.id);
                if (!widget) continue;

                const needsRefresh =
                    imagePathChanged || layoutChanged || visibilityChanged ||
                    timeoutChanged || nameChanged;

                if (!needsRefresh) continue;

                if (imagePathChanged) {
                    // Full refresh handles layout + image reselection
                    this._refreshProfile(existing, true);
                } else if (visibilityChanged && existing.visible) {
                    this._applyWidgetLayout(widget, existing);
                    this._selectRandomImage(existing, false, true);
                } else if (layoutChanged || visibilityChanged) {
                    this._applyWidgetLayout(widget, existing);
                    this._updateWidgetAppearance(widget, existing);
                }

                if (timeoutChanged) {
                    this._scheduleProfileRefresh(existing);
                }

                // Replace the incoming profile with the existing (mutated) reference
                // so that runtime-updated fields (timeLastUpdate, currentImagePath,
                // _statusMessage, cachedFiles, etc.) are not lost.
                incoming[i] = existing;
            }

            this._profiles = incoming;
            this._rebuildProfileIndex();

            // Ensure active-profile-id is valid
            const currentActiveId = this.settings.get_string('active-profile-id');
            const activeId = currentActiveId ||
                             (incoming[0]?.id ?? '');
            const nextActiveId = incoming.some(p => p.id === activeId)
                ? activeId
                : (incoming[0]?.id ?? '');
            if (currentActiveId !== nextActiveId)
                this.settings.set_string('active-profile-id', nextActiveId);
        } finally {
            this._reloadingProfiles = false;
        }
    };
}