'use strict';

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
import Cairo from 'cairo';
import Pango from 'gi://Pango';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const FRAME_TILE_WIDTH = 360;
const FRAME_TILE_HEIGHT = 250;
const FRAME_TILE_PADDING = 12;
const FRAME_TILE_SPACING = 12;
const FRAME_TILE_VERTICAL_PADDING = 8;
const FRAME_THUMBNAIL_SIZE = 34;
const MAX_THUMBNAIL_SCAN_DEPTH = 6;
const MAX_THUMBNAIL_SCAN_FILES = 20000;
const SUPPORTED_IMAGE_EXTENSIONS = [
    '.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg',
];
const SPACING_XS = 6;
const SPACING_SM = 12;
const SPACING_MD = 18;

function appendHeartPath(cr, x, y, heartSize) {
    cr.newPath();
    const centerX = x + heartSize * 0.5;
    const lobeCenterY = y + heartSize * 0.25;
    const lobeRadius = heartSize * 0.25;
    const tipY = y + heartSize * 0.88;
    const leftCenterX = x + heartSize * 0.25;
    const rightCenterX = x + heartSize * 0.75;
    const dx = centerX - leftCenterX;
    const dy = tipY - lobeCenterY;
    const distanceSquared = dx * dx + dy * dy;
    const tangentScale = lobeRadius ** 2 / distanceSquared;
    const perpendicularScale = lobeRadius *
        Math.sqrt(distanceSquared - lobeRadius ** 2) / distanceSquared;
    const leftTangentX = leftCenterX +
        tangentScale * dx - perpendicularScale * dy;
    const leftTangentY = lobeCenterY +
        tangentScale * dy + perpendicularScale * dx;
    const rightTangentX = 2 * centerX - leftTangentX;
    const tangentAngle = Math.atan2(
        leftTangentY - lobeCenterY,
        leftTangentX - leftCenterX
    );
    const rightTangentAngle = Math.atan2(
        leftTangentY - lobeCenterY,
        rightTangentX - rightCenterX
    );

    cr.moveTo(centerX, lobeCenterY);
    cr.arcNegative(
        leftCenterX, lobeCenterY,
        lobeRadius, 0, tangentAngle - 2 * Math.PI
    );
    cr.lineTo(centerX, tipY);
    cr.lineTo(rightTangentX, leftTangentY);
    cr.arcNegative(
        rightCenterX, lobeCenterY,
        lobeRadius, rightTangentAngle, -Math.PI
    );
    cr.closePath();
}

function appendRoundedRectanglePath(cr, x, y, width, height, radius) {
    const cornerRadius = Math.min(radius, width / 2, height / 2);
    cr.newPath();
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

export default class PictureDesktopWidgetPreferences extends ExtensionPreferences {
    // Create a consistent icon-and-label button for preference actions.
    _createActionButton(label, iconName, cssClass = '', customIcon = null) {
        const button = new Gtk.Button();
        const content = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        const icon = customIcon || new Gtk.Image({
            icon_name: iconName,
            pixel_size: 16,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        const text = new Gtk.Label({
            label,
            xalign: 0,
        });
        content.append(icon);
        content.append(text);
        button.set_child(content);
        for (const cls of cssClass.split(/\s+/).filter(Boolean))
            button.add_css_class(cls);
        return button;
    }

    _attachRimIconPointerAnimation(icon, state) {
        icon.setPointerTarget = (x, y) => {
            state.targetX = x;
            state.targetY = y;
            if (state.tickCallbackId)
                return;

            state.tickCallbackId = icon.add_tick_callback(
                (_widget, frameClock) => {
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
                        icon.queue_draw();
                        return false;
                    }

                    icon.queue_draw();
                    return true;
                }
            );
        };
    }

    // Draw the support heart at the compact size used by the action button.
    _createSupportHeartIcon() {
        const icon = new Gtk.DrawingArea({
            content_width: 16,
            content_height: 16,
            width_request: 16,
            height_request: 16,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        const pointer = {
            x: 8,
            y: 8,
            targetX: 8,
            targetY: 8,
            tickCallbackId: 0,
            lastFrameTime: 0,
        };

        icon.set_draw_func((_area, cr, width, height) => {
            const size = Math.min(width, height) * 0.84;
            const x = (width - size) / 2;
            const y = (height - size) / 2;
            const centerX = width / 2;
            const centerY = height / 2;
            const directionX = pointer.x - centerX;
            const directionY = pointer.y - centerY;
            const pointerDistance = Math.hypot(directionX, directionY);
            const unitX = pointerDistance > 0 ? directionX / pointerDistance : 0;
            const unitY = pointerDistance > 0 ? directionY / pointerDistance : 0;
            const horizontalEdgeDistance = unitX > 0
                ? (width - centerX) / unitX
                : unitX < 0
                    ? centerX / -unitX
                    : Infinity;
            const verticalEdgeDistance = unitY > 0
                ? (height - centerY) / unitY
                : unitY < 0
                    ? centerY / -unitY
                    : Infinity;
            const edgeDistance = Math.min(
                horizontalEdgeDistance,
                verticalEdgeDistance
            );
            const progress = Math.min(1, pointerDistance / edgeDistance);
            const lightCenterX = centerX + unitX * size * 0.38 * progress;
            const lightCenterY = centerY + unitY * size * 0.38 * progress;
            appendHeartPath(cr, x, y, size);

            const rimLight = new Cairo.RadialGradient(
                pointer.x, pointer.y, 0,
                pointer.x, pointer.y, size * 1.2
            );
            rimLight.addColorStopRGBA(0.15, 1, 0.1, 0.42, 1);
            rimLight.addColorStopRGBA(0.45, 0.96, 0.02, 0.28, 1);
            rimLight.addColorStopRGBA(0.75, 0.65, 0, 0.19, 1);
            rimLight.addColorStopRGBA(1, 0.25, 0, 0.07, 1);
            cr.setLineWidth(size * 0.16);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setSource(rimLight);
            cr.stroke();

            appendHeartPath(cr, x, y, size);
            const heartFill = new Cairo.RadialGradient(
                lightCenterX, lightCenterY, 0,
                lightCenterX, lightCenterY, size
            );
            heartFill.addColorStopRGBA(0, 0.76, 0.015, 0.23, 1);
            heartFill.addColorStopRGBA(0.45, 0.68, 0.006, 0.19, 1);
            heartFill.addColorStopRGBA(1, 0.48, 0, 0.13, 1);
            cr.setSource(heartFill);
            cr.fill();
        });

        this._attachRimIconPointerAnimation(icon, pointer);
        return icon;
    }

    _createBugReportIcon() {
        const icon = new Gtk.DrawingArea({
            content_width: 16,
            content_height: 16,
            width_request: 16,
            height_request: 16,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        const pointer = {
            x: 8,
            y: 8,
            targetX: 8,
            targetY: 8,
            tickCallbackId: 0,
            lastFrameTime: 0,
        };

        icon.set_draw_func((_area, cr, width, height) => {
            const size = Math.min(width, height) * 0.84;
            const centerX = width / 2;
            const centerY = height / 2;
            const directionX = pointer.x - centerX;
            const directionY = pointer.y - centerY;
            const pointerDistance = Math.hypot(directionX, directionY);
            const unitX = pointerDistance > 0
                ? directionX / pointerDistance
                : 0;
            const unitY = pointerDistance > 0
                ? directionY / pointerDistance
                : 0;
            const horizontalEdgeDistance = unitX > 0
                ? (width - centerX) / unitX
                : unitX < 0
                    ? centerX / -unitX
                    : Infinity;
            const verticalEdgeDistance = unitY > 0
                ? (height - centerY) / unitY
                : unitY < 0
                    ? centerY / -unitY
                    : Infinity;
            const edgeDistance = Math.min(
                horizontalEdgeDistance,
                verticalEdgeDistance
            );
            const progress = Math.min(1, pointerDistance / edgeDistance);
            const lightCenterX = centerX + unitX * size * 0.38 * progress;
            const lightCenterY = centerY + unitY * size * 0.38 * progress;
            const glow = new Cairo.RadialGradient(
                pointer.x, pointer.y, 0,
                pointer.x, pointer.y, size * 1.2 * 0.7
            );
            glow.addColorStopRGBA(0.15, 1, 1, 1, 1);
            glow.addColorStopRGBA(0.5, 0.8, 0.8, 0.8, 1);
            glow.addColorStopRGBA(1, 0.38, 0.38, 0.38, 1);
            const bodyX = centerX - size * 0.18;
            const bodyY = centerY - size * 0.22;
            const bodyWidth = size * 0.36;
            const bodyHeight = size * 0.48;

            const drawBugBody = () => {
                appendRoundedRectanglePath(
                    cr,
                    bodyX,
                    bodyY,
                    bodyWidth,
                    bodyHeight,
                    bodyWidth / 2
                );
                cr.newSubPath();
                cr.arc(
                    centerX,
                    centerY - size * 0.32,
                    size * 0.13,
                    0,
                    Math.PI * 2
                );
            };
            const drawBug = () => {
                drawBugBody();
                cr.newSubPath();
                cr.moveTo(centerX - size * 0.07, centerY - size * 0.41);
                cr.lineTo(centerX - size * 0.2, centerY - size * 0.5);
                cr.newSubPath();
                cr.moveTo(centerX + size * 0.07, centerY - size * 0.41);
                cr.lineTo(centerX + size * 0.2, centerY - size * 0.5);
                for (const side of [-1, 1]) {
                    for (const offset of [-0.15, 0, 0.15]) {
                        const legY = centerY + size * offset;
                        cr.newSubPath();
                        cr.moveTo(centerX + side * size * 0.16, legY);
                        cr.lineTo(centerX + side * size * 0.31, legY);
                        cr.lineTo(centerX + side * size * 0.4, legY +
                            Math.sign(offset || side) * size * 0.1);
                    }
                }
            };

            drawBug();
            cr.setLineWidth(size * 0.11);
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setSource(glow);
            cr.stroke();

            drawBugBody();
            const fill = new Cairo.RadialGradient(
                lightCenterX,
                lightCenterY,
                0,
                lightCenterX,
                lightCenterY,
                size
            );
            fill.addColorStopRGBA(0, 0.768, 0.768, 0.768, 1);
            fill.addColorStopRGBA(0.45, 0.672, 0.672, 0.672, 1);
            fill.addColorStopRGBA(1, 0.015, 0.015, 0.015, 1);
            cr.setSource(fill);
            cr.fill();
            drawBug();
            cr.setLineWidth(size * 0.055);
            cr.setSourceRGBA(1, 1, 1, 0.9);
            cr.stroke();
        });

        this._attachRimIconPointerAnimation(icon, pointer);
        return icon;
    }

    // Build the frame dashboard, settings page, and their signal handlers.
    fillPreferencesWindow(window) {
        this.settings = this.getSettings();
        this._developerErrors = [];
        window.set_default_size(900, 800);
        this._profiles = this._normalizeProfiles(this._loadProfiles());
        this._activeProfileId = this.settings.get_string('active-profile-id') ||
                                this._profiles[0]?.id || '';

        if (!this._profiles.some(p => p.id === this._activeProfileId))
            this._activeProfileId = this._profiles[0]?.id || '';

        this._frameCards = new Map();
        this._frameStack = null;
        this._frameDashboardFlow = null;
        this._settingsHeaderTitle = null;
        this._deleteFrameButton = null;
        this._profileSaveTimeoutId = 0;
        this._frameTileStyleProvider = null;
        this._supportHeartIcon = null;
        this._bugReportIcon = null;

        const windowMotionController = new Gtk.EventControllerMotion();
        windowMotionController.connect('motion', (_controller, x, y) => {
            const width = Math.max(1, window.get_width());
            const height = Math.max(1, window.get_height());
            for (const icon of [
                this._supportHeartIcon,
                this._bugReportIcon,
            ]) {
                if (!icon)
                    continue;
                icon.setPointerTarget(
                    Math.max(0, Math.min(16, x * 16 / width)),
                    Math.max(0, Math.min(16, y * 16 / height))
                );
            }
            this._updateFrameTileRims(window, x, y);
        });
        windowMotionController.connect(
            'leave', () => this._clearFrameTileRims()
        );
        window.add_controller(windowMotionController);

        // Add the dashboard header and top-level container.
        const page = new Adw.PreferencesPage();
        page.set_title(_('Image Frames'));
        page.set_name(_('Image Frames'));
        const aboutButton = new Gtk.Button({
            icon_name: 'help-about-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: _('About'),
        });
        aboutButton.add_css_class('about-action-button');
        aboutButton.set_tooltip_text(_('About'));
        aboutButton.connect('clicked', () => this._showAboutDialog(window));
        const footerBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            hexpand: true,
            halign: Gtk.Align.END,
        });
        footerBox.append(aboutButton);

        const shellGroup = new Adw.PreferencesGroup();
        const shellBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_MD,
            hexpand: true,
        });
        shellGroup.add(shellBox);
        page.add(shellGroup);

        const headerBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: SPACING_SM,
            hexpand: true,
            margin_bottom: SPACING_SM,
        });
        const headerText = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_XS,
            hexpand: true,
        });
        const headerTitle = new Gtk.Label({
            label: _('Image Frames'),
            xalign: 0,
            wrap: true,
        });
        headerTitle.add_css_class('title-1');
        const headerSubtitle = new Gtk.Label({
            label: _('Create and edit image frames for your desktop.'),
            xalign: 0,
            wrap: true,
        });
        headerSubtitle.add_css_class('dim-label');
        headerText.append(headerTitle);
        headerText.append(headerSubtitle);

        headerBox.append(headerText);

        this._frameStack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.SLIDE_LEFT_RIGHT,
            transition_duration: 320,
            hexpand: true,
            vexpand: true,
        });
        shellBox.append(this._frameStack);
        shellBox.append(footerBox);

        window.add(page);

        // The dashboard presents one tile for each saved frame.
        const dashboardBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_MD,
            hexpand: true,
            vexpand: true,
        });
        dashboardBox.append(headerBox);
        const dashboardScroll = new Gtk.ScrolledWindow({
            hexpand: true,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        this._frameDashboardFlow = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE,
            valign: Gtk.Align.START,
            row_spacing: SPACING_XS,
            column_spacing: SPACING_SM,
            homogeneous: false,
            min_children_per_line: 2,
            max_children_per_line: 2,
        });
        this._frameDashboardFlow.add_css_class('image-frame-dashboard-flow');
        dashboardScroll.set_child(this._frameDashboardFlow);
        dashboardBox.append(dashboardScroll);
        this._frameStack.add_named(dashboardBox, 'dashboard');

        // The settings panel edits the currently selected frame.
        const settingsBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_SM,
            hexpand: true,
            vexpand: true,
        });
        settingsBox.add_css_class('image-frame-settings-panel');

        const settingsHeader = new Gtk.CenterBox({
            hexpand: true,
            margin_bottom: SPACING_SM,
        });
        settingsHeader.add_css_class('image-frame-settings-header');
        const settingsBack = new Gtk.Button({
            icon_name: 'go-previous-symbolic',
            tooltip_text: _('Back to image frames'),
            valign: Gtk.Align.CENTER,
        });
        settingsBack.add_css_class('image-frame-back-button');
        settingsBack.connect('clicked', () => this._showDashboard());

        this._settingsHeaderTitle = new Gtk.Label({
            label: this._getActiveProfile()?.name || _('Frame 1'),
            xalign: 0.5,
            justify: Gtk.Justification.CENTER,
            ellipsize: Pango.EllipsizeMode.END,
            max_width_chars: 40,
            valign: Gtk.Align.CENTER,
        });
        this._settingsHeaderTitle.add_css_class('title-1');
        const titleEditIcon = new Gtk.Image({
            icon_name: 'document-edit-symbolic',
            pixel_size: 14,
            valign: Gtk.Align.CENTER,
        });
        const titleButtonContent = new Gtk.CenterBox();
        titleButtonContent.set_center_widget(this._settingsHeaderTitle);
        titleButtonContent.set_end_widget(titleEditIcon);
        const titleButton = new Gtk.Button();
        titleButton.set_child(titleButtonContent);
        titleButton.add_css_class('frame-title-edit-button');
        titleButton.set_tooltip_text(_('Edit frame title'));
        titleButton.connect('clicked', () => this._editActiveFrameName(window));
        settingsHeader.set_start_widget(settingsBack);
        settingsHeader.set_center_widget(titleButton);
        settingsBox.append(settingsHeader);

        const settingsScroll = new Gtk.ScrolledWindow({
            hexpand: true,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            overlay_scrolling: false,
        });
        const settingsContent = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_MD,
            hexpand: true,
            vexpand: true,
            halign: Gtk.Align.FILL,
            margin_start: SPACING_XS,
            margin_end: SPACING_XS,
            margin_bottom: SPACING_SM,
        });
        settingsContent.add_css_class('image-frame-settings-content');
        settingsScroll.set_child(settingsContent);

        // Keep frame identity and hidden state together.
        const frameGroup = new Adw.PreferencesGroup();
        frameGroup.set_title(_('Frame'));
        frameGroup.set_description(
            _('Choose whether this frame is hidden on the desktop.')
        );

        this._hiddenRow = new Adw.SwitchRow({
            title: _('Hidden on Desktop'),
            subtitle: _('Hide this frame from the desktop without deleting it'),
        });
        this._hiddenRow.set_active(this._getActiveProfile()?.visible === false);
        this._hiddenRow.connect('notify::active', () => {
            const profile = this._getActiveProfile();
            if (!profile) return;
            profile.visible = !this._hiddenRow.get_active();
            this._queueSaveProfiles();
            this._updateFrameTile(profile);
        });
        frameGroup.add(this._hiddenRow);

        this._deleteFrameButton = this._createActionButton(_('Delete selected frame'), 'user-trash-symbolic', 'image-frame-action-button destructive-action');
        this._deleteFrameButton.connect('clicked', () => {
            const idx = this._profiles.findIndex(p => p.id === this._activeProfileId);
            if (idx < 0 || this._profiles.length <= 1) return;

            const dialog = new Adw.MessageDialog({
                transient_for: window,
                heading: _('Delete image frame?'),
                body: _(
                    'The frame “%s” and all its settings will be removed.'
                ).format(this._profiles[idx].name || this._profiles[idx].id),
                close_response: 'cancel',
            });
            dialog.add_response('cancel', _('_Cancel'));
            dialog.add_response('remove', _('_Delete'));
            dialog.set_response_appearance('remove', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');

            dialog.connect('response', (dlg, response) => {
                if (response !== 'remove') {
                    dlg.destroy();
                    return;
                }

                this._profiles.splice(idx, 1);
                this._activeProfileId = this._profiles[Math.max(0, idx - 1)].id;
                this.settings.set_string('active-profile-id', this._activeProfileId);
                this._saveProfiles();
                this._refreshFrameDashboard();
                this._showDashboard();
                dlg.destroy();
            });
            dialog.present();
        });

        // Keep folder selection separate from layout and image timing.
        const imageGroup = new Adw.PreferencesGroup();
        imageGroup.set_title(_('Image'));
        imageGroup.set_description(
            _('Choose the folder that supplies images for this frame.')
        );

        this._imagePathRow = this._createFolderChooserRow(
            _('Folder'), settingsScroll,
            () => this._getActiveProfile()?.imagePath || '',
            value => this._setActiveProfileValue('imagePath', value)
        );
        imageGroup.add(this._imagePathRow);

        const layoutGroup = new Adw.PreferencesGroup();
        layoutGroup.set_title(_('Layout'));
        layoutGroup.set_description(
            _('Adjust the frame size, position, aspect ratio, and corners.')
        );

        this._sizeRow = this._createSpinRow(
            _('Widget Size (px)'), 50, 2000, 1, 10,
            () => this._getActiveProfile()?.widgetSize || 200,
            value => this._setActiveProfileValue('widgetSize', value)
        );
        this._sizeRow.set_subtitle(_('Controls the overall footprint of the frame'));
        layoutGroup.add(this._sizeRow);

        this._xPositionRow = this._createSpinRow(
            _('X Position (px)'), 0, 100000, 5, 50,
            () => this._getActiveProfile()?.widgetPositionX || 0,
            value => this._setActiveProfileValue('widgetPositionX', value)
        );
        layoutGroup.add(this._xPositionRow);

        this._yPositionRow = this._createSpinRow(
            _('Y Position (px)'), 0, 100000, 5, 50,
            () => this._getActiveProfile()?.widgetPositionY || 0,
            value => this._setActiveProfileValue('widgetPositionY', value)
        );
        layoutGroup.add(this._yPositionRow);

        this._aspectRatioRow = this._createSliderRow(
            _('Aspect Ratio'), 0.25, 4, 0.01, 0.1,
            () => this._getActiveProfile()?.widgetAspectRatio || 1.0,
            value => this._setActiveProfileValue('widgetAspectRatio', value)
        );
        this._aspectRatioRow.set_subtitle(_('Width relative to height (1.0 = square)'));
        layoutGroup.add(this._aspectRatioRow);

        this._cornerRadiusRow = this._createSliderRow(
            _('Corner Radius (%)'), 0, 100, 1, 10,
            () => this._getActiveProfile()?.widgetCornerRadius ?? 20,
            value => this._setActiveProfileValue('widgetCornerRadius', value)
        );
        this._cornerRadiusRow.set_subtitle(_('Percentage of the shortest side'));
        layoutGroup.add(this._cornerRadiusRow);

        const timingGroup = new Adw.PreferencesGroup();
        timingGroup.set_title(_('Image Changes'));
        timingGroup.set_description(
            _('Set how often images change and how the transition looks.')
        );
        this._timeoutRow = this._createSpinRow(
            _('Refresh Interval (s)'), 5, 100000, 5, 60,
            () => this._getActiveProfile()?.widgetTimeout || 60,
            value => this._setActiveProfileValue('widgetTimeout', value)
        );
        this._timeoutRow.set_subtitle(_('How often a new random image is selected'));
        timingGroup.add(this._timeoutRow);

        this._fadeDurationRow = this._createSpinRow(
            _('Fade Duration (ms)'), 0, 3000, 50, 500,
            () => this._getActiveProfile()?.fadeDuration ?? 700,
            value => this._setActiveProfileValue('fadeDuration', value)
        );
        this._fadeDurationRow.set_subtitle(
            _('Set to 0 to change images instantly')
        );
        timingGroup.add(this._fadeDurationRow);

        // Separate destructive actions from the editable frame settings.
        const actionsGroup = new Adw.PreferencesGroup();
        actionsGroup.set_title(_('Actions'));
        actionsGroup.set_description(
            _('Use this button to remove the currently selected frame.')
        );
        const actionsBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            hexpand: true,
            halign: Gtk.Align.FILL,
            margin_bottom: SPACING_SM,
        });
        actionsBox.append(this._deleteFrameButton);
        actionsGroup.add(actionsBox);

        settingsContent.append(frameGroup);
        settingsContent.append(imageGroup);
        settingsContent.append(layoutGroup);
        settingsContent.append(timingGroup);
        settingsContent.append(actionsGroup);
        settingsBox.append(settingsScroll);
        this._frameStack.add_named(settingsBox, 'settings');

        this._refreshFrameDashboard();
        this._showDashboard();
        this._installFrameTileStyles();

        window.connect('close-request', () => {
            this._flushQueuedProfileSave();
            for (const tile of this._frameCards.values())
                this._cancelFrameThumbnail(tile);
            this._uninstallFrameTileStyles();
            this.settings = null;
        });

        // Initial sync
        this._updateSettingRows();
    }

    /**
     * Preferences UI notes:
     * - The preferences window manages multiple "frames" (profiles) and
     *   exposes a dashboard with tiles and a detailed settings page.
     * - UI helpers below create reusable rows (spin, slider, folder chooser)
     *   following GNOME HIG patterns.
     */

    // -----------------------------------------------------------------------
    // Profile helpers
    // -----------------------------------------------------------------------

    // Merge saved values with defaults while retaining any supplied runtime state.
    _normalizeProfile(profile = {}, fallback = {}) {
        return {
            ...fallback,
            ...profile,
            id: profile.id || fallback.id ||
                `profile-${Math.random().toString(36).slice(2, 10)}`,
            name: profile.name || fallback.name || _('New image frame'),
            imagePath: profile.imagePath ?? fallback.imagePath ?? '',
            widgetSize: Number.isFinite(Number(profile.widgetSize))
                ? Number(profile.widgetSize)
                : (Number(fallback.widgetSize) || 200),
            widgetPositionX: Number.isFinite(Number(profile.widgetPositionX))
                ? Number(profile.widgetPositionX)
                : (Number(fallback.widgetPositionX) || 100),
            widgetPositionY: Number.isFinite(Number(profile.widgetPositionY))
                ? Number(profile.widgetPositionY)
                : (Number(fallback.widgetPositionY) || 100),
            widgetAspectRatio: Number.isFinite(Number(profile.widgetAspectRatio))
                ? Number(profile.widgetAspectRatio)
                : (Number(fallback.widgetAspectRatio) || 1.0),
            widgetTimeout: Number.isFinite(Number(profile.widgetTimeout))
                ? Number(profile.widgetTimeout)
                : (Number(fallback.widgetTimeout) || 60),
            fadeDuration: Number.isFinite(Number(profile.fadeDuration))
                ? Number(profile.fadeDuration)
                : (Number(fallback.fadeDuration) || 700),
            widgetCornerRadius: Number.isFinite(Number(profile.widgetCornerRadius))
                ? Number(profile.widgetCornerRadius)
                : (Number(fallback.widgetCornerRadius) || 20),
            timeLastUpdate: Number.isFinite(Number(profile.timeLastUpdate))
                ? Number(profile.timeLastUpdate)
                : (Number(fallback.timeLastUpdate) || 0),
            currentImagePath: profile.currentImagePath ??
                              fallback.currentImagePath ?? '',
            cachedFiles: Array.isArray(profile.cachedFiles)
                ? profile.cachedFiles
                : (Array.isArray(fallback.cachedFiles)
                    ? fallback.cachedFiles
                    : []),
            cachedFolderPath: profile.cachedFolderPath ??
                              fallback.cachedFolderPath ?? '',
            visible: profile.visible !== false && fallback.visible !== false,
            requiresRescan: profile.requiresRescan === true ||
                            fallback.requiresRescan === true ||
                            (profile.requiresRescan === undefined &&
                             fallback.requiresRescan === undefined),
        };
    }

    // Normalize stored profiles and remove untouched legacy placeholders.
    _normalizeProfiles(profiles) {
        if (!Array.isArray(profiles)) return [];
        return profiles
            .map(p => this._normalizeProfile(p))
            .filter(profile => !this._isLegacyPlaceholderProfile(profile));
    }

    // Identify empty defaults left behind by earlier profile formats.
    _isLegacyPlaceholderProfile(profile) {
        if (!profile) return false;
        const legacyNames = new Set([
            _('Default widget'),
            _('New profile'),
            _('New image frame'),
        ]);
        const hasMeaningfulData =
            profile.imagePath ||
            profile.currentImagePath ||
            (Array.isArray(profile.cachedFiles) && profile.cachedFiles.length > 0) ||
            profile.widgetSize !== 200 ||
            profile.widgetPositionX !== 100 ||
            profile.widgetPositionY !== 100 ||
            profile.widgetAspectRatio !== 1.0 ||
            profile.widgetTimeout !== 60 ||
            profile.fadeDuration !== 700 ||
            profile.widgetCornerRadius !== 20 ||
            profile.visible === false;
        return legacyNames.has(profile.name) && !hasMeaningfulData;
    }

    // Read saved profiles and report malformed settings in developer output.
    _loadProfiles() {
        try {
            const raw = this.settings.get_string('widget-profiles');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed;
        } catch (error) {
            const message = `Unable to parse image frame settings: ${error}`;
            this._recordDeveloperError(message);
        }
        return [];
    }

    // Persist user-editable settings without transient image/cache state.
    _saveProfiles() {
        // Strip after normalizing: normalization fills in the transient fields.
        const toSave = this._normalizeProfiles(this._profiles).map(profile => {
            const {
                currentImagePath,
                cachedFiles,
                cachedFolderPath,
                requiresRescan,
                timeLastUpdate,
                ...persistentProfile
            } = profile;
            return persistentProfile;
        });
        const serializedProfiles = JSON.stringify(toSave);
        if (this.settings.get_string('widget-profiles') !== serializedProfiles)
            this.settings.set_string('widget-profiles', serializedProfiles);
    }

    // Make a new frame with a unique display name and offset position.
    _createProfile() {
        const offset = this._profiles.length * 40;
        return this._normalizeProfile({
            id: `profile-${Math.random().toString(36).slice(2, 10)}`,
            name: this._getNextFrameName(),
            imagePath: '',
            widgetSize: 200,
            widgetPositionX: 100 + offset,
            widgetPositionY: 100 + offset,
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

    // Return the selected profile, falling back to the first one available.
    _getActiveProfile() {
        return this._profiles.find(p => p.id === this._activeProfileId) ||
               this._profiles[0];
    }

    // Store the selected frame and refresh UI that depends on the selection.
    _setActiveFrame(frameId) {
        const profile = this._profiles.find(p => p.id === frameId);
        if (!profile) return;
        this._activeProfileId = profile.id;
        if (this.settings)
            this.settings.set_string('active-profile-id', profile.id);
        this._syncFrameTileSelection();
        this._updateSettingRows();
    }

    // Update the selected profile and invalidate cached images if its folder changes.
    _setActiveProfileValue(key, value) {
        const profile = this._getActiveProfile();
        if (!profile) return;
        if (key === 'imagePath' && profile.imagePath !== value) {
            profile.currentImagePath = '';
            profile.cachedFiles = [];
            profile.cachedFolderPath = '';
            profile.timeLastUpdate = 0;
            profile.requiresRescan = true;
        }
        profile[key] = value;
        this._queueSaveProfiles();
        if (key === 'name') {
            this._updateFrameTile(profile);
            this._syncActiveFrameHeaders(profile);
        } else if (key === 'visible') {
            this._updateFrameTile(profile);
        } else if (key === 'imagePath') {
            const tile = this._frameCards.get(profile.id);
            if (tile)
                this._loadFrameTileThumbnail(profile, tile);
        }
    }

    // -----------------------------------------------------------------------
    // UI sync helpers
    // -----------------------------------------------------------------------

    // Populate every settings control from the currently selected profile.
    _updateSettingRows() {
        const profile = this._getActiveProfile();
        if (!profile) {
            return;
        }

        this._syncActiveFrameHeaders(profile);
        if (this._sizeRow)
            this._sizeRow.set_value(profile.widgetSize || 200);
        if (this._xPositionRow)
            this._xPositionRow.set_value(profile.widgetPositionX || 0);
        if (this._yPositionRow)
            this._yPositionRow.set_value(profile.widgetPositionY || 0);
        if (this._timeoutRow)
            this._timeoutRow.set_value(profile.widgetTimeout || 60);
        if (this._fadeDurationRow)
            this._fadeDurationRow.set_value(profile.fadeDuration ?? 700);
        if (this._cornerRadiusRow)
            this._cornerRadiusRow.set_value(profile.widgetCornerRadius ?? 20);
        if (this._aspectRatioRow)
            this._aspectRatioRow.set_value(profile.widgetAspectRatio || 1.0);
        if (this._imagePathRow)
            this._imagePathRow.set_subtitle(profile.imagePath || '');
        const isHidden = profile.visible === false;
        if (this._hiddenRow && this._hiddenRow.get_active() !== isHidden)
            this._hiddenRow.set_active(isHidden);
        if (this._deleteFrameButton)
            this._deleteFrameButton.set_sensitive(this._profiles.length > 1);
    }

    // Switch the preferences stack back to the frame overview.
    _showDashboard() {
        if (this._frameStack)
            this._frameStack.set_visible_child_name('dashboard');
    }

    // Switch the preferences stack to the selected frame's controls.
    _showSettingsPage() {
        if (this._frameStack)
            this._frameStack.set_visible_child_name('settings');
    }

    // Keep diagnostic messages available in the developer-output view.
    _recordDeveloperError(message) {
        if (message) {
            this._developerErrors.push(String(message));
            console.warn(message);
        }
    }

    // Assemble environment and error details into copyable support output.
    _getDeveloperOutput() {
        const profileCount = Array.isArray(this._profiles) ? this._profiles.length : 0;
        const activeProfile = this._getActiveProfile();
        const settingsPath = this.settings.settings_schema.get_id();
        const errors = this._developerErrors.length
            ? this._developerErrors.join('\n')
            : _('No preference errors have been captured.');

        return [
            _('Picture Desktop Widget Remake developer output'),
            `${_('Version')}: ${this._getExtensionVersion()}`,
            `${_('UUID')}: ${this.metadata?.uuid || _('Unknown')}`,
            `${_('Settings schema')}: ${settingsPath}`,
            `${_('Profiles loaded')}: ${profileCount}`,
            `${_('Active profile')}: ${activeProfile?.name || _('None')}`,
            '',
            _('Preference errors:'),
            errors,
        ].join('\n');
    }

    // Present support diagnostics in a read-only window with a copy action.
    _showDeveloperOutput(window) {
        const dialog = new Gtk.Window({
            title: _('Developer Output'),
            transient_for: window,
            modal: true,
            default_width: 620,
            default_height: 420,
        });
        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_SM,
            margin_top: SPACING_MD,
            margin_bottom: SPACING_MD,
            margin_start: SPACING_MD,
            margin_end: SPACING_MD,
        });
        const output = new Gtk.TextView({
            editable: false,
            monospace: true,
            wrap_mode: Gtk.WrapMode.WORD_CHAR,
            vexpand: true,
        });
        output.get_buffer().set_text(this._getDeveloperOutput(), -1);
        const scroll = new Gtk.ScrolledWindow({
            hexpand: true,
            vexpand: true,
            min_content_height: 280,
        });
        scroll.set_child(output);
        const actions = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: SPACING_XS,
            halign: Gtk.Align.END,
        });
        const copyButton = this._createActionButton(
            _('Copy Output'),
            'edit-copy-symbolic',
            'image-frame-action-button'
        );
        copyButton.connect('clicked', () => {
            const display = Gdk.Display.get_default();
            if (display)
                display.get_clipboard().set(this._getDeveloperOutput());
        });
        const closeButton = this._createActionButton(
            _('Close'),
            'window-close-symbolic',
            'image-frame-action-button'
        );
        closeButton.connect('clicked', () => dialog.close());
        actions.append(copyButton);
        actions.append(closeButton);
        content.append(scroll);
        content.append(actions);
        dialog.set_child(content);
        dialog.present();
    }

    // Format the extension metadata version for display in the preferences UI.
    _getExtensionVersion() {
        const versionName = this.metadata?.['version-name'];
        if (versionName)
            return String(versionName);
        const version = this.metadata?.version;
        if (version !== undefined && version !== null && version !== '')
            return String(version);
        return _('Unknown');
    }

    // Show project credits, version, links, and additional information actions.
    _showAboutDialog(window) {
        const dialog = new Gtk.Window({
            title: _('About'),
            transient_for: window,
            modal: false,
            resizable: false,
            default_width: 520,
        });

        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_XS,
            margin_top: SPACING_MD,
            margin_bottom: SPACING_MD,
            margin_start: SPACING_MD,
            margin_end: SPACING_MD,
        });
        const branding = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_XS,
            halign: Gtk.Align.CENTER,
            margin_top: SPACING_MD,
        });
        const logoPixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(
            GLib.build_filenamev([this.path, 'icon.png']),
            128,
            128,
            true
        );
        const logo = Gtk.Picture.new_for_paintable(
            Gdk.Texture.new_for_pixbuf(logoPixbuf)
        );
        logo.set_content_fit(Gtk.ContentFit.CONTAIN);
        logo.set_can_shrink(true);
        logo.set_size_request(128, 128);
        logo.set_halign(Gtk.Align.CENTER);
        logo.set_valign(Gtk.Align.CENTER);
        logo.set_hexpand(false);
        logo.set_vexpand(false);
        const title = new Gtk.Label({
            label: _('Picture Desktop Widget Remake'),
            xalign: 0.5,
            wrap: true,
            hexpand: true,
        });
        branding.append(logo);
        branding.append(title);
        const subtitle = new Gtk.Label({
            label: _('Version %s').format(this._getExtensionVersion()),
            xalign: 0.5,
            wrap: true,
            hexpand: true,
        });
        subtitle.add_css_class('dim-label');
        const credits = new Gtk.Label({
            label: _('Maintained by: Maximilian Rosenbaum'),
            xalign: 0.5,
            wrap: true,
            hexpand: true,
        });
        credits.set_margin_bottom(SPACING_XS);

        const actions = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: SPACING_SM,
            halign: Gtk.Align.CENTER,
        });
        const supportHeartIcon = this._createSupportHeartIcon();
        const bugReportIcon = this._createBugReportIcon();
        const bugReportButton = this._createActionButton(
            _('Report a Bug'),
            'dialog-warning-symbolic',
            'image-frame-action-button',
            bugReportIcon
        );
        bugReportButton.connect('clicked', () => {
            this._openExternalUrl(
                'https://github.com/ZeysMockingjay/Picture-desktop-widget-remake/issues'
            );
        });
        const buyMeACoffeeButton = this._createActionButton(
            _('Buy Me a Coffee'),
            'emblem-favorite-symbolic',
            'image-frame-action-button',
            supportHeartIcon
        );
        buyMeACoffeeButton.connect('clicked', () => {
            this._openExternalUrl('https://buymeacoffee.com/MaximilianRosenbaum');
        });

        actions.append(bugReportButton);
        actions.append(buyMeACoffeeButton);
        content.append(branding);
        content.append(subtitle);
        content.append(credits);
        content.append(actions);
        dialog.set_child(content);
        this._supportHeartIcon = supportHeartIcon;
        this._bugReportIcon = bugReportIcon;

        const motionController = new Gtk.EventControllerMotion();
        motionController.connect('motion', (_controller, x, y) => {
            const width = Math.max(1, dialog.get_width());
            const height = Math.max(1, dialog.get_height());
            for (const icon of [supportHeartIcon, bugReportIcon]) {
                const [hasBounds, bounds] = icon.compute_bounds(dialog);
                if (!hasBounds)
                    continue;

                const centerX = bounds.get_x() + bounds.get_width() / 2;
                const centerY = bounds.get_y() + bounds.get_height() / 2;
                const horizontalRange = Math.max(
                    centerX,
                    width - centerX,
                    1
                );
                const verticalRange = Math.max(
                    centerY,
                    height - centerY,
                    1
                );
                icon.setPointerTarget(
                    Math.max(0, Math.min(
                        16,
                        8 + (x - centerX) * 8 / horizontalRange
                    )),
                    Math.max(0, Math.min(
                        16,
                        8 + (y - centerY) * 8 / verticalRange
                    ))
                );
            }
        });
        dialog.add_controller(motionController);
        dialog.connect('close-request', () => {
            if (this._supportHeartIcon === supportHeartIcon)
                this._supportHeartIcon = null;
            if (this._bugReportIcon === bugReportIcon)
                this._bugReportIcon = null;
            return false;
        });
        dialog.present();
    }

    // Launch a link with the desktop's default handler and record failures.
    _openExternalUrl(url) {
        try {
            Gio.AppInfo.launch_default_for_uri(url, null);
        } catch (error) {
            this._recordDeveloperError(`Unable to open URL ${url}: ${error}`);
        }
    }

    _editActiveFrameName(window) {
        const profile = this._getActiveProfile();
        if (!profile)
            return;

        const dialog = new Adw.MessageDialog({
            transient_for: window,
            heading: _('Edit frame title'),
            body: _('Enter a name for this frame.'),
            close_response: 'cancel',
        });
        dialog.add_response('cancel', _('_Cancel'));
        dialog.add_response('save', _('_Save'));
        dialog.set_response_appearance(
            'save', Adw.ResponseAppearance.SUGGESTED
        );
        dialog.set_default_response('save');

        const nameEntry = new Gtk.Entry({
            text: profile.name || '',
            placeholder_text: _('Frame name'),
            activates_default: true,
            hexpand: true,
            height_request: 40,
        });
        dialog.set_extra_child(nameEntry);
        const updateSaveEnabled = () => {
            dialog.set_response_enabled(
                'save', nameEntry.get_text().trim().length > 0
            );
        };
        nameEntry.connect('changed', updateSaveEnabled);
        updateSaveEnabled();

        dialog.connect('response', (dlg, response) => {
            if (response === 'save') {
                this._setActiveProfileValue(
                    'name', nameEntry.get_text().trim()
                );
            }
            dlg.destroy();
        });
        dialog.present();
        nameEntry.grab_focus();
    }

    // Keep the settings page heading in sync with the active frame.
    _syncActiveFrameHeaders(profile) {
        if (this._settingsHeaderTitle)
            this._settingsHeaderTitle.set_label(profile?.name || _('Image Frames'));
    }

    // Apply the selected style to only the active frame tile.
    _syncFrameTileSelection() {
        for (const [profileId, tile] of this._frameCards) {
            if (profileId === this._activeProfileId)
                tile.add_css_class('frame-selected');
            else
                tile.remove_css_class('frame-selected');
        }
    }

    // Refresh labels and thumbnail state on one dashboard tile after an edit.
    _updateFrameTile(profile) {
        const tile = this._frameCards.get(profile.id);
        if (!tile)
            return;
        if (tile._titleLabel)
            tile._titleLabel.set_label(profile.name || _('Image frame'));
        if (tile._subtitleLabel)
            tile._subtitleLabel.set_label(profile.id === this._activeProfileId ? _('Open its settings') : _('Tap to edit'));
        const isHidden = profile.visible === false;
        if (tile._thumbnailHiddenIcon)
            tile._thumbnailHiddenIcon.set_visible(isHidden);
        if (tile._thumbnailImagePath &&
            tile._thumbnailIsHidden !== isHidden) {
            this._setFrameTileThumbnailImage(
                profile, tile, tile._thumbnailImagePath
            );
        }
    }

    _drawFrameRimLight(cr, width, height, pointerX, pointerY, styleWidget, {
        inset = 1.5,
        radius = 12,
        lineWidth = 2,
        active = true,
        baseFrame = false,
    } = {}) {
        const styleContext = styleWidget.get_style_context();
        const [hasAccentColor, accentColor] =
            styleContext.lookup_color('accent_bg_color');
        const color = hasAccentColor
            ? accentColor
            : styleContext.get_color();
        const x = inset;
        const y = inset;
        const innerWidth = Math.max(0, width - inset * 2);
        const innerHeight = Math.max(0, height - inset * 2);

        if (baseFrame) {
            appendRoundedRectanglePath(
                cr, x, y, innerWidth, innerHeight, radius
            );
            cr.setLineWidth(lineWidth + 2);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setSourceRGBA(color.red, color.green, color.blue, 0.24);
            cr.stroke();
        }

        if (!active)
            return;

        const light = new Cairo.RadialGradient(
            pointerX, pointerY, 0,
            pointerX, pointerY, Math.hypot(width, height) * 0.65
        );
        light.addColorStopRGBA(
            0, color.red, color.green, color.blue, 0.85
        );
        light.addColorStopRGBA(
            0.35, color.red, color.green, color.blue, 0.48
        );
        light.addColorStopRGBA(
            1, color.red, color.green, color.blue, 0
        );
        appendRoundedRectanglePath(
            cr, x, y, innerWidth, innerHeight, radius
        );
        cr.setLineWidth(lineWidth);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setSource(light);
        cr.stroke();
    }

    _cancelFrameThumbnail(tile) {
        tile._thumbnailCancellable?.cancel();
        tile._thumbnailCancellable = null;
        const job = tile._thumbnailScanJob;
        if (!job)
            return;

        tile._thumbnailScanJob = null;
        if (job.id)
            GLib.Source.remove(job.id);
        if (job.enumerator) {
            try {
                job.enumerator.close(null);
            } catch (error) {
                this._recordDeveloperError(
                    `Unable to close thumbnail scan for ${job.folderPath}: ${error}`
                );
            }
        }
    }

    _loadFrameTileThumbnail(profile, tile) {
        if (tile._thumbnailFolderPath === profile.imagePath)
            return;

        this._cancelFrameThumbnail(tile);
        tile._thumbnailFolderPath = profile.imagePath;
        tile._thumbnailHasImage = false;
        tile._thumbnailImagePath = '';
        tile._thumbnailIsHidden = null;
        tile._thumbnailPicture = null;
        tile._thumbnailPixbuf = null;
        tile._thumbnailHiddenIcon.set_visible(profile.visible === false);
        tile._thumbnailOverlay.set_child(tile._thumbnailPlaceholder);
        tile._thumbnailRim.queue_draw();

        if (!profile.imagePath)
            return;

        const job = {
            folderPath: profile.imagePath,
            directories: [{
                file: Gio.File.new_for_path(profile.imagePath),
                relativeBase: '',
                depth: 0,
            }],
            fileNames: [],
            enumerator: null,
            relativeBase: '',
            directoryFile: null,
            directoryDepth: 0,
            processedFiles: 0,
            id: 0,
        };
        tile._thumbnailScanJob = job;

        const finish = () => {
            if (tile._thumbnailScanJob !== job)
                return;
            if (job.enumerator) {
                const enumerator = job.enumerator;
                job.enumerator = null;
                try {
                    enumerator.close(null);
                } catch (error) {
                    this._recordDeveloperError(
                        `Unable to close thumbnail scan for ${job.folderPath}: ${error}`
                    );
                }
            }
            tile._thumbnailScanJob = null;

            const firstImage = job.fileNames.sort()[0];
            if (!firstImage)
                return;

            const imagePath = GLib.build_filenamev([
                job.folderPath,
                firstImage,
            ]);
            this._loadFrameTileImage(profile, tile, imagePath);
        };

        const processBatch = () => {
            if (tile._thumbnailScanJob !== job)
                return GLib.SOURCE_REMOVE;

            let processed = 0;
            try {
                while (processed < 100 &&
                    job.processedFiles < MAX_THUMBNAIL_SCAN_FILES) {
                    if (!job.enumerator) {
                        const nextDirectory = job.directories.shift();
                        if (!nextDirectory) {
                            finish();
                            return GLib.SOURCE_REMOVE;
                        }
                        if (nextDirectory.depth >= MAX_THUMBNAIL_SCAN_DEPTH)
                            continue;

                        job.enumerator = nextDirectory.file.enumerate_children(
                            'standard::name,standard::type',
                            Gio.FileQueryInfoFlags.NONE,
                            null
                        );
                        job.relativeBase = nextDirectory.relativeBase;
                        job.directoryFile = nextDirectory.file;
                        job.directoryDepth = nextDirectory.depth;
                    }

                    const info = job.enumerator.next_file(null);
                    processed++;
                    job.processedFiles++;
                    if (!info) {
                        job.enumerator.close(null);
                        job.enumerator = null;
                        continue;
                    }

                    const childName = info.get_name();
                    if (childName.startsWith('.'))
                        continue;
                    const relativePath = job.relativeBase
                        ? `${job.relativeBase}/${childName}`
                        : childName;
                    const childFile = job.directoryFile.get_child(childName);
                    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                        job.directories.push({
                            file: childFile,
                            relativeBase: relativePath,
                            depth: job.directoryDepth + 1,
                        });
                    } else if (SUPPORTED_IMAGE_EXTENSIONS.some(
                        extension => childName.toLowerCase().endsWith(extension)
                    )) {
                        job.fileNames.push(relativePath);
                    }
                }
            } catch (error) {
                if (job.enumerator) {
                    try {
                        job.enumerator.close(null);
                    } catch (closeError) {
                        this._recordDeveloperError(
                            `Unable to close thumbnail scan for ${job.folderPath}: ${closeError}`
                        );
                    }
                    job.enumerator = null;
                }
                job.directories = [];
                this._recordDeveloperError(
                    `Unable to scan frame thumbnail folder ${job.folderPath}: ${error}`
                );
                finish();
                return GLib.SOURCE_REMOVE;
            }

            if (job.processedFiles >= MAX_THUMBNAIL_SCAN_FILES) {
                finish();
                return GLib.SOURCE_REMOVE;
            }
            job.id = GLib.idle_add(
                GLib.PRIORITY_DEFAULT_IDLE,
                processBatch
            );
            return GLib.SOURCE_REMOVE;
        };

        job.id = GLib.idle_add(
            GLib.PRIORITY_DEFAULT_IDLE,
            processBatch
        );
    }

    // Use GNOME's thumbnailer: it decodes in a separate process, whereas
    // GdkPixbuf's async loaders can still block the window on large photos.
    async _loadFrameTileImage(profile, tile, imagePath) {
        const cancellable = new Gio.Cancellable();
        tile._thumbnailCancellable = cancellable;
        try {
            const pixbuf = await this._getThumbnail(imagePath, cancellable);
            if (cancellable.is_cancelled())
                return;
            tile._thumbnailPixbuf = pixbuf;
            this._setFrameTileThumbnailImage(profile, tile, imagePath);
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                this._recordDeveloperError(
                    `Unable to load frame thumbnail ${imagePath}: ${error}`
                );
            }
        }
    }

    async _getThumbnail(imagePath, cancellable) {
        const file = Gio.File.new_for_path(imagePath);
        const uri = file.get_uri();
        const info = await new Promise((resolve, reject) => {
            file.query_info_async(
                'standard::content-type,time::modified',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT_IDLE,
                cancellable,
                (source, result) => {
                    try {
                        resolve(source.query_info_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                }
            );
        });
        const modified = info.get_attribute_uint64('time::modified');

        this._thumbnailFactory ??= GnomeDesktop.DesktopThumbnailFactory.new(
            GnomeDesktop.DesktopThumbnailSize.LARGE
        );
        const factory = this._thumbnailFactory;
        const cachedPath = factory.lookup(uri, modified);
        if (cachedPath)
            return GdkPixbuf.Pixbuf.new_from_file(cachedPath);

        const pixbuf = await new Promise((resolve, reject) => {
            factory.generate_thumbnail_async(
                uri,
                info.get_content_type(),
                cancellable,
                (source, result) => {
                    try {
                        resolve(source.generate_thumbnail_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                }
            );
        });
        factory.save_thumbnail_async(
            pixbuf, uri, modified, cancellable,
            (source, result) => {
                try {
                    source.save_thumbnail_finish(result);
                } catch (error) {
                    // Only the shared thumbnail cache is affected.
                    console.debug(`Unable to save thumbnail: ${error}`);
                }
            }
        );
        return pixbuf;
    }

    _setFrameTileThumbnailImage(profile, tile, imagePath) {
        const isHidden = profile.visible === false;
        if (tile._thumbnailImagePath === imagePath &&
            tile._thumbnailIsHidden === isHidden)
            return;

        try {
            let picture = tile._thumbnailPicture;
            if (!picture) {
                picture = new Gtk.Picture({
                    can_shrink: true,
                    content_fit: Gtk.ContentFit.COVER,
                    width_request: FRAME_THUMBNAIL_SIZE,
                    height_request: FRAME_THUMBNAIL_SIZE,
                    halign: Gtk.Align.CENTER,
                    valign: Gtk.Align.CENTER,
                    hexpand: false,
                    vexpand: false,
                });
                picture.add_css_class('frame-thumbnail');
                tile._thumbnailPicture = picture;
            }

            const source = tile._thumbnailPixbuf;
            let displayPixbuf = source;
            if (isHidden) {
                displayPixbuf = source.copy();
                source.saturate_and_pixelate(displayPixbuf, 0, false);
            }
            picture.set_paintable(Gdk.Texture.new_for_pixbuf(displayPixbuf));

            tile._thumbnailImagePath = imagePath;
            tile._thumbnailIsHidden = isHidden;
            tile._thumbnailOverlay.set_child(picture);
            tile._thumbnailHasImage = true;
            tile._thumbnailRim.queue_draw();
        } catch (error) {
            this._recordDeveloperError(
                `Unable to load frame thumbnail ${imagePath}: ${error}`
            );
        }
    }

    // Return the first unused sequential "Frame N" name.
    _getNextFrameName() {
        const usedNumbers = new Set();
        for (const profile of this._profiles) {
            const match = /^Frame\s+(\d+)$/u.exec(profile.name || '');
            if (match)
                usedNumbers.add(Number(match[1]));
        }
        let frameNumber = 1;
        while (usedNumbers.has(frameNumber))
            frameNumber++;
        return `Frame ${frameNumber}`;
    }

    // Debounce profile writes while the user changes controls rapidly.
    _queueSaveProfiles() {
        if (!this.settings)
            return;
        if (this._profileSaveTimeoutId) {
            GLib.Source.remove(this._profileSaveTimeoutId);
            this._profileSaveTimeoutId = 0;
        }
        this._profileSaveTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._profileSaveTimeoutId = 0;
            this._saveProfiles();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Persist a pending edit immediately before the preferences window closes.
    _flushQueuedProfileSave() {
        if (this._profileSaveTimeoutId) {
            GLib.Source.remove(this._profileSaveTimeoutId);
            this._profileSaveTimeoutId = 0;
            this._saveProfiles();
        }
    }

    // Rebuild dashboard tiles from profile state and restore selection.
    _refreshFrameDashboard() {
        if (!this._frameDashboardFlow)
            return;

        for (const tile of this._frameCards.values())
            this._cancelFrameThumbnail(tile);

        let child = this._frameDashboardFlow.get_first_child();
        while (child) {
            const next = child.get_next_sibling();
            this._frameDashboardFlow.remove(child);
            child = next;
        }

        this._frameCards = new Map();

        const addTile = this._buildFrameTile({ isAdd: true });
        {
            const child = new Gtk.FlowBoxChild({
                hexpand: false,
                halign: Gtk.Align.CENTER,
                width_request: FRAME_TILE_WIDTH,
                height_request: FRAME_TILE_HEIGHT,
            });
            child.set_child(addTile);
            this._frameDashboardFlow.insert(child, -1);
        }

        for (const profile of this._profiles) {
            const tile = this._buildFrameTile({ profile, isActive: profile.id === this._activeProfileId });
            this._frameCards.set(profile.id, tile);
            {
                const child = new Gtk.FlowBoxChild({
                    hexpand: false,
                    halign: Gtk.Align.CENTER,
                    width_request: FRAME_TILE_WIDTH,
                    height_request: FRAME_TILE_HEIGHT,
                });
                child.set_child(tile);
                this._frameDashboardFlow.insert(child, -1);
            }
        }

        this._syncFrameTileSelection();
        this._updateSettingRows();
    }

    _buildFrameTile({ profile = null, isAdd = false, isActive = false }) {
        // Build a clickable tile used on the dashboard representing a
        // profile (or the add-new tile). Tiles are fixed-size buttons
        // that contain an icon, title, subtitle and optional status line.
        const tile = new Gtk.Button({
            width_request: FRAME_TILE_WIDTH,
            height_request: FRAME_TILE_HEIGHT,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            hexpand: false,
            vexpand: false,
        });
        tile.set_has_frame(true);
        tile.add_css_class('frame-tile');
        if (isAdd) {
            tile.add_css_class('frame-add-tile');
            tile.add_css_class('suggested-action');
        }
        if (isActive)
            tile.add_css_class('frame-selected');

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: FRAME_TILE_SPACING,
            margin_top: FRAME_TILE_VERTICAL_PADDING,
            margin_bottom: FRAME_TILE_VERTICAL_PADDING,
            margin_start: FRAME_TILE_PADDING,
            margin_end: FRAME_TILE_PADDING,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            vexpand: false,
        });
        const icon = new Gtk.Image({
            icon_name: isAdd ? 'list-add-symbolic' : 'folder-pictures-symbolic',
            pixel_size: FRAME_THUMBNAIL_SIZE,
            width_request: FRAME_THUMBNAIL_SIZE,
            height_request: FRAME_THUMBNAIL_SIZE,
            halign: Gtk.Align.CENTER,
        });
        const thumbnailOverlay = new Gtk.Overlay({
            width_request: FRAME_THUMBNAIL_SIZE,
            height_request: FRAME_THUMBNAIL_SIZE,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        thumbnailOverlay.add_css_class('frame-thumbnail-container');
        thumbnailOverlay.set_overflow(Gtk.Overflow.HIDDEN);
        thumbnailOverlay.set_child(icon);
        const hiddenIcon = new Gtk.Image({
            icon_name: 'view-conceal-symbolic',
            pixel_size: 18,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            visible: !isAdd && profile.visible === false,
        });
        hiddenIcon.add_css_class('frame-thumbnail-hidden-icon');
        hiddenIcon.set_can_target(false);
        thumbnailOverlay.add_overlay(hiddenIcon);
        const thumbnailRim = new Gtk.DrawingArea();
        thumbnailRim.set_can_target(false);
        thumbnailOverlay.add_overlay(thumbnailRim);
        const title = new Gtk.Label({
            label: isAdd ? _('Add image frame') : (profile.name || _('Image frame')),
            xalign: 0.5,
            justify: Gtk.Justification.CENTER,
            wrap: true,
        });
        title.set_halign(Gtk.Align.CENTER);
        title.add_css_class('title-3');
        const subtitle = new Gtk.Label({
            label: isAdd ? _('Create a new frame') : _('Open its settings'),
            xalign: 0.5,
            justify: Gtk.Justification.CENTER,
            wrap: true,
        });
        subtitle.set_halign(Gtk.Align.CENTER);
        subtitle.add_css_class('dim-label');

        box.append(thumbnailOverlay);
        box.append(title);
        box.append(subtitle);
        const tileContent = new Gtk.Overlay({
            hexpand: true,
            vexpand: true,
        });
        tileContent.set_child(box);
        const rimLight = new Gtk.DrawingArea();
        rimLight.set_can_target(false);
        tileContent.add_overlay(rimLight);
        tile.set_child(tileContent);
        tile._titleLabel = title;
        tile._subtitleLabel = subtitle;
        tile._thumbnailOverlay = thumbnailOverlay;
        tile._thumbnailPlaceholder = icon;
        tile._thumbnailHiddenIcon = hiddenIcon;
        tile._thumbnailRim = thumbnailRim;
        tile._thumbnailHasImage = false;
        tile._frameRimLight = rimLight;

        const rimState = {
            active: false,
            x: FRAME_TILE_WIDTH / 2,
            y: FRAME_TILE_HEIGHT / 2,
        };
        rimLight.set_draw_func((_area, cr, width, height) => {
            this._drawFrameRimLight(
                cr, width, height, rimState.x, rimState.y, tile,
                { active: rimState.active, radius: 12, lineWidth: 2 }
            );
        });
        const thumbnailRimState = {
            active: false,
            x: FRAME_THUMBNAIL_SIZE / 2,
            y: FRAME_THUMBNAIL_SIZE / 2,
        };
        thumbnailRim.set_draw_func((_area, cr, width, height) => {
            if (!tile._thumbnailHasImage)
                return;
            this._drawFrameRimLight(
                cr, width, height,
                thumbnailRimState.x, thumbnailRimState.y, tile,
                {
                    active: thumbnailRimState.active,
                    baseFrame: true,
                    inset: 1,
                    radius: 6,
                    lineWidth: 2,
                }
            );
        });
        tile._frameRimState = rimState;
        tile._thumbnailRimState = thumbnailRimState;

        if (isAdd) {
            tile.connect('clicked', () => {
                const profileToAdd = this._createProfile();
                this._profiles.push(profileToAdd);
                this._activeProfileId = profileToAdd.id;
                this.settings.set_string('active-profile-id', profileToAdd.id);
                this._saveProfiles();
                this._refreshFrameDashboard();
                this._showSettingsPage();
            });
        } else {
            tile.connect('clicked', () => {
                this._setActiveFrame(profile.id);
                this._showSettingsPage();
            });
            this._loadFrameTileThumbnail(profile, tile);
        }

        return tile;
    }

    _updateFrameTileRims(window, x, y) {
        const dashboardVisible =
            this._frameStack?.get_visible_child_name() === 'dashboard';

        for (const tile of this._frameCards.values()) {
            const rimLight = tile._frameRimLight;
            const rimState = tile._frameRimState;
            const thumbnailRim = tile._thumbnailRim;
            const thumbnailRimState = tile._thumbnailRimState;
            const [hasTileBounds, tileBounds] = tile.compute_bounds(window);
            const withinTile = dashboardVisible && hasTileBounds &&
                x >= tileBounds.get_x() &&
                x <= tileBounds.get_x() + tileBounds.get_width() &&
                y >= tileBounds.get_y() &&
                y <= tileBounds.get_y() + tileBounds.get_height();
            const [hasRimBounds, rimBounds] = rimLight.compute_bounds(window);
            const [hasThumbnailBounds, thumbnailBounds] =
                thumbnailRim.compute_bounds(window);

            rimState.active = withinTile && hasRimBounds;
            thumbnailRimState.active = withinTile && hasThumbnailBounds;
            if (hasRimBounds) {
                rimState.x = Math.max(
                    0,
                    Math.min(
                        rimLight.get_width(),
                        x - rimBounds.get_x()
                    )
                );
                rimState.y = Math.max(
                    0,
                    Math.min(
                        rimLight.get_height(),
                        y - rimBounds.get_y()
                    )
                );
            }
            if (hasThumbnailBounds) {
                thumbnailRimState.x = Math.max(
                    0,
                    Math.min(
                        thumbnailRim.get_width(),
                        x - thumbnailBounds.get_x()
                    )
                );
                thumbnailRimState.y = Math.max(
                    0,
                    Math.min(
                        thumbnailRim.get_height(),
                        y - thumbnailBounds.get_y()
                    )
                );
            }

            rimLight.queue_draw();
            thumbnailRim.queue_draw();
        }
    }

    _clearFrameTileRims() {
        for (const tile of this._frameCards.values()) {
            tile._frameRimState.active = false;
            tile._thumbnailRimState.active = false;
            tile._frameRimLight.queue_draw();
            tile._thumbnailRim.queue_draw();
        }
    }

    _installFrameTileStyles() {
        // Provide small CSS tweaks for selected tiles. Ensures a consistent
        // visual treatment across themes.
        if (this._frameTileStyleProvider)
            return;

        this._frameTileStyleProvider = new Gtk.CssProvider();
        const css = `
            .frame-tile {
                min-width: ${FRAME_TILE_WIDTH}px;
                min-height: ${FRAME_TILE_HEIGHT}px;
                max-height: ${FRAME_TILE_HEIGHT}px;
                padding: 0;
                border-radius: 12px;
            }

            .frame-tile.frame-add-tile {
                min-width: ${FRAME_TILE_WIDTH}px;
                min-height: ${FRAME_TILE_HEIGHT}px;
                max-height: ${FRAME_TILE_HEIGHT}px;
                padding: 0;
                margin: 0;
            }

            .image-frame-dashboard-flow > flowboxchild,
            .image-frame-dashboard-flow > flowboxchild:hover,
            .image-frame-dashboard-flow > flowboxchild:focus,
            .image-frame-dashboard-flow > flowboxchild:selected {
                background-color: transparent;
                border-color: transparent;
                box-shadow: none;
                outline-style: none;
            }

            .frame-thumbnail-container,
            .frame-thumbnail {
                border-radius: 7px;
                overflow: hidden;
            }

            .frame-thumbnail-hidden-icon {
                color: @theme_fg_color;
                background-color: alpha(@window_bg_color, 0.82);
                border-radius: 9999px;
                padding: 3px;
            }

            .image-frame-action-button {
                min-height: 32px;
                border-radius: 12px;
                padding: 4px 10px;
                margin: 0;
            }

            .about-action-button {
                min-width: 32px;
                min-height: 32px;
                padding: 0;
                border-radius: 50%;
            }

            .image-frame-action-button > box {
                spacing: 6px;
            }

            .image-frame-action-button.image-frame-action-button-compact {
                min-height: 28px;
                padding: 2px 8px;
            }

            .image-frame-settings-panel {
                padding: 0;
            }

            .image-frame-settings-header {
                margin-bottom: 0;
            }

            .image-frame-back-button {
                min-width: 30px;
                min-height: 30px;
                padding: 0;
                border-radius: 50%;
            }

            .frame-title-edit-button {
                padding: 2px 6px;
                border-radius: 8px;
            }

            .frame-tile.frame-selected {
                box-shadow: inset 0 0 0 2px @accent_bg_color;
            }

            .frame-tile.frame-selected:hover {
                box-shadow: inset 0 0 0 2px @accent_bg_color;
            }
        `;
        if (this._frameTileStyleProvider.load_from_data.length >= 2)
            this._frameTileStyleProvider.load_from_data(css, css.length);
        else
            this._frameTileStyleProvider.load_from_data(css);

        const display = Gdk.Display.get_default();
        if (display) {
            Gtk.StyleContext.add_provider_for_display(
                display,
                this._frameTileStyleProvider,
                Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
            );
        }
    }

    // Remove the per-window CSS provider when the preferences close.
    _uninstallFrameTileStyles() {
        if (!this._frameTileStyleProvider)
            return;

        const display = Gdk.Display.get_default();
        if (display) {
            Gtk.StyleContext.remove_provider_for_display(
                display,
                this._frameTileStyleProvider
            );
        }
        this._frameTileStyleProvider = null;
    }

    // -----------------------------------------------------------------------
    // Widget factories (GNOME HIG compliant)
    // -----------------------------------------------------------------------

    // Bind a numeric spin row to the supplied profile getter and setter.
    _createSpinRow(title, lower, upper, stepIncrement, pageIncrement,
                   getter, setter) {
        const row = new Adw.SpinRow({
            title: title,
            adjustment: new Gtk.Adjustment({
                lower: lower,
                upper: upper,
                step_increment: stepIncrement,
                page_increment: pageIncrement,
                value: getter(),
            }),
        });
        row.connect('notify::value', () => {
            const newValue = row.get_value();
            const currentValue = getter();
            if (newValue !== currentValue) {
                setter(Math.round(newValue));
            }
        });
        return row;
    }

    // Bind a slider row to the supplied profile getter and setter.
    _createSliderRow(title, lower, upper, stepIncrement, pageIncrement,
                     getter, setter) {
        const digits = stepIncrement < 1
            ? Math.ceil(-Math.log10(stepIncrement))
            : 0;

        const row = new Adw.ActionRow({ title: title });
        const adjustment = new Gtk.Adjustment({
            lower: lower,
            upper: upper,
            step_increment: stepIncrement,
            page_increment: pageIncrement,
            value: getter(),
        });
        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: adjustment,
            digits: digits,
            hexpand: true,
            valign: Gtk.Align.CENTER,
        });
        scale.set_draw_value(true);
        scale.set_value_pos(Gtk.PositionType.RIGHT);
        scale.connect('value-changed', () => {
            const newValue = scale.get_value();
            const currentValue = getter();
            if (newValue !== currentValue) {
                setter(newValue);
            }
        });
        row.set_value = value => scale.set_value(value);
        row.get_value = () => scale.get_value();
        row.add_suffix(scale);
        row.activatable_widget = scale;
        return row;
    }

    // Create a folder picker row that displays and updates the chosen path.
    _createFolderChooserRow(title, page, getter, setter) {
        const row = new Adw.ActionRow({
            title: title,
            activatable: false,
        });
        row.set_subtitle(getter() || '');

        const button = this._createActionButton(
            _('Choose Folder'),
            'folder-open-symbolic',
            'image-frame-action-button'
        );
        button.connect('clicked', () => {
            const dialog = new Gtk.FileChooserDialog({
                title: _('Select Image Folder'),
                transient_for: page.get_root(),
                modal: true,
                action: Gtk.FileChooserAction.SELECT_FOLDER,
            });
            dialog.add_button(_('_Cancel'), Gtk.ResponseType.CANCEL);
            dialog.add_button(_('_Open'), Gtk.ResponseType.OK);

            dialog.connect('response', (dlg, response) => {
                if (response === Gtk.ResponseType.OK) {
                    const folderPath = dlg.get_file().get_path();
                    setter(folderPath);
                    row.set_subtitle(folderPath);
                }
                dlg.destroy();
            });
            dialog.present();
        });
        const suffixBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 0,
            hexpand: false,
            halign: Gtk.Align.END,
            valign: Gtk.Align.CENTER,
        });
        suffixBox.append(button);
        row.add_suffix(suffixBox);
        return row;
    }
}