'use strict';

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Cairo from 'cairo';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const FRAME_TILE_SIZE = 200;
const FRAME_TILE_PADDING = 12;
const FRAME_TILE_SPACING = 12;
const SPACING_XS = 6;
const SPACING_SM = 12;
const SPACING_MD = 18;

export default class PictureDesktopWidgetPreferences extends ExtensionPreferences {
    // Create a consistent icon-and-label button for preference actions.
    _createActionButton(label, iconName, cssClass = '') {
        const button = new Gtk.Button();
        const content = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        const icon = new Gtk.Image({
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

    // Build the frame dashboard, settings page, and their signal handlers.
    fillPreferencesWindow(window) {
        this.settings = this.getSettings();
        this._developerErrors = [];
        window.set_default_size(780, 700);
        this._profiles = this._normalizeProfiles(this._loadProfiles());
        this._activeProfileId = this.settings.get_string('active-profile-id') ||
                                this._profiles[0]?.id || '';

        if (!this._profiles.some(p => p.id === this._activeProfileId))
            this._activeProfileId = this._profiles[0]?.id || '';

        this._frameCards = new Map();
        this._frameStack = null;
        this._frameDashboardFlow = null;
        this._settingsHeaderTitle = null;
        this._settingsHeaderSubtitle = null;
        this._deleteFrameButton = null;
        this._profileSaveTimeoutId = 0;
        this._frameTileStyleProvider = null;

        // Add the shared page header and top-level container.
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

        const shellGroup = new Adw.PreferencesGroup();
        const shellBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_MD,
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
        headerBox.append(aboutButton);
        shellBox.append(headerBox);

        this._frameStack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.SLIDE_LEFT_RIGHT,
            transition_duration: 220,
            hexpand: true,
            vexpand: true,
        });
        shellBox.append(this._frameStack);

        const aboutActions = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            halign: Gtk.Align.END,
            margin_top: SPACING_SM,
        });
        aboutActions.append(aboutButton);
        shellBox.append(aboutActions);

        window.add(page);

        // The dashboard presents one tile for each saved frame.
        const dashboardBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            hexpand: true,
            vexpand: true,
        });
        const dashboardScroll = new Gtk.ScrolledWindow({
            hexpand: true,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        this._frameDashboardFlow = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE,
            valign: Gtk.Align.START,
            row_spacing: SPACING_SM,
            column_spacing: SPACING_SM,
            homogeneous: false,
            max_children_per_line: 4,
        });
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

        const settingsHeader = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: SPACING_SM,
            hexpand: true,
            margin_bottom: SPACING_SM,
        });
        settingsHeader.add_css_class('image-frame-settings-header');
        const settingsBack = this._createActionButton(
            _('Back to image frames'),
            'go-previous-symbolic',
            'image-frame-action-button image-frame-action-button-compact'
        );
        settingsBack.set_tooltip_text(_('Back to image frames'));
        settingsBack.connect('clicked', () => this._showDashboard());

        const settingsHeaderText = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_XS,
            hexpand: true,
        });
        this._settingsHeaderTitle = new Gtk.Label({
            label: _('Image Frame Settings'),
            xalign: 0,
            wrap: true,
        });
        this._settingsHeaderTitle.add_css_class('title-1');
        this._settingsHeaderSubtitle = new Gtk.Label({
            label: _('Edit the selected frame below.'),
            xalign: 0,
            wrap: true,
        });
        this._settingsHeaderSubtitle.add_css_class('dim-label');
        settingsHeaderText.append(this._settingsHeaderTitle);
        settingsHeaderText.append(this._settingsHeaderSubtitle);
        settingsHeader.append(settingsBack);
        settingsHeader.append(settingsHeaderText);
        settingsBox.append(settingsHeader);

        const settingsScroll = new Gtk.ScrolledWindow({
            hexpand: true,
            vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        const settingsContent = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_MD,
            hexpand: true,
            vexpand: true,
            margin_end: SPACING_SM,
            margin_bottom: SPACING_MD,
        });
        settingsScroll.set_child(settingsContent);

        // Keep frame identity and visibility controls together.
        const frameGroup = new Adw.PreferencesGroup();
        frameGroup.set_title(_('Image Frame Details'));
        frameGroup.set_description(
            _('Name the frame and decide whether it is visible on the desktop.')
        );

        this._frameNameRow = new Adw.EntryRow({ title: _('Image Frame Name') });
        this._frameNameRow.set_text(this._getActiveProfile()?.name || _('Frame 1'));
        this._frameNameRow.connect('notify::text', () => {
            const profile = this._getActiveProfile();
            if (!profile) return;
            profile.name = this._frameNameRow.get_text();
            this._queueSaveProfiles();
            this._updateFrameTile(profile);
            this._syncActiveFrameHeaders(profile);
        });
        frameGroup.add(this._frameNameRow);

        this._visibleRow = new Adw.SwitchRow({
            title: _('Visible on Desktop'),
            subtitle: _('Show or hide this image frame without deleting it'),
        });
        this._visibleRow.set_active(this._getActiveProfile()?.visible !== false);
        this._visibleRow.connect('notify::active', () => {
            const profile = this._getActiveProfile();
            if (!profile) return;
            profile.visible = this._visibleRow.get_active();
            this._queueSaveProfiles();
            this._updateFrameTile(profile);
        });
        frameGroup.add(this._visibleRow);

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

        // Group image source, sizing, layout, and refresh controls.
        const imageGroup = new Adw.PreferencesGroup();
        imageGroup.set_title(_('Image Source'));
        imageGroup.set_description(
            _('Pick the folder, size, position, rounding, and refresh timing for this frame.')
        );

        this._imagePathRow = this._createFolderChooserRow(
            _('Image Folder'), settingsScroll,
            () => this._getActiveProfile()?.imagePath || '',
            value => this._setActiveProfileValue('imagePath', value)
        );
        imageGroup.add(this._imagePathRow);

        this._sizeRow = this._createSpinRow(
            _('Widget Size (px)'), 50, 2000, 1, 10,
            () => this._getActiveProfile()?.widgetSize || 200,
            value => this._setActiveProfileValue('widgetSize', value)
        );
        this._sizeRow.set_subtitle(_('Controls the overall footprint of the frame'));
        imageGroup.add(this._sizeRow);

        this._xPositionRow = this._createSpinRow(
            _('X Position (px)'), 0, 100000, 5, 50,
            () => this._getActiveProfile()?.widgetPositionX || 0,
            value => this._setActiveProfileValue('widgetPositionX', value)
        );
        imageGroup.add(this._xPositionRow);

        this._yPositionRow = this._createSpinRow(
            _('Y Position (px)'), 0, 100000, 5, 50,
            () => this._getActiveProfile()?.widgetPositionY || 0,
            value => this._setActiveProfileValue('widgetPositionY', value)
        );
        imageGroup.add(this._yPositionRow);

        this._aspectRatioRow = this._createSliderRow(
            _('Aspect Ratio'), 0.25, 4, 0.01, 0.1,
            () => this._getActiveProfile()?.widgetAspectRatio || 1.0,
            value => this._setActiveProfileValue('widgetAspectRatio', value)
        );
        this._aspectRatioRow.set_subtitle(_('Width relative to height (1.0 = square)'));
        imageGroup.add(this._aspectRatioRow);

        this._cornerRadiusRow = this._createSliderRow(
            _('Corner Radius (%)'), 0, 100, 1, 10,
            () => this._getActiveProfile()?.widgetCornerRadius || 20,
            value => this._setActiveProfileValue('widgetCornerRadius', value)
        );
        this._cornerRadiusRow.set_subtitle(_('Percentage of the shortest side'));
        imageGroup.add(this._cornerRadiusRow);

        this._timeoutRow = this._createSpinRow(
            _('Refresh Interval (s)'), 5, 100000, 5, 60,
            () => this._getActiveProfile()?.widgetTimeout || 60,
            value => this._setActiveProfileValue('widgetTimeout', value)
        );
        this._timeoutRow.set_subtitle(_('How often a new random image is selected'));
        imageGroup.add(this._timeoutRow);

        this._fadeDurationRow = this._createSpinRow(
            _('Fade Duration (ms)'), 0, 3000, 50, 500,
            () => this._getActiveProfile()?.fadeDuration ?? 700,
            value => this._setActiveProfileValue('fadeDuration', value)
        );
        this._fadeDurationRow.set_subtitle(
            _('Set to 0 to change images instantly')
        );
        imageGroup.add(this._fadeDurationRow);

        this._currentInfoRow = new Adw.ActionRow({
            title: _('Current Image'),
            subtitle: this._getActiveProfile()?.currentImagePath || _('(none selected yet)'),
            activatable: false,
        });
        imageGroup.add(this._currentInfoRow);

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
        settingsContent.append(actionsGroup);
        settingsBox.append(settingsScroll);
        this._frameStack.add_named(settingsBox, 'settings');

        this._refreshFrameDashboard();
        this._showDashboard();
        this._installFrameTileStyles();

        window.connect('close-request', () => {
            this._flushQueuedProfileSave();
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
        const toSave = this._normalizeProfiles(this._profiles.map(profile => {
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
        if (this._frameNameRow && this._frameNameRow.get_text() !== (profile.name || _('Frame 1')))
            this._frameNameRow.set_text(profile.name || _('Frame 1'));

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
            this._cornerRadiusRow.set_value(profile.widgetCornerRadius || 20);
        if (this._aspectRatioRow)
            this._aspectRatioRow.set_value(profile.widgetAspectRatio || 1.0);
        if (this._imagePathRow)
            this._imagePathRow.set_subtitle(profile.imagePath || '');
        if (this._visibleRow)
            this._visibleRow.set_active(profile.visible !== false);
        if (this._currentInfoRow) {
            this._currentInfoRow.set_subtitle(
                profile.currentImagePath || _('(none selected yet)')
            );
        }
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
            modal: true,
            resizable: false,
            default_width: 520,
        });

        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_SM,
            margin_top: SPACING_MD,
            margin_bottom: SPACING_MD,
            margin_start: SPACING_MD,
            margin_end: SPACING_MD,
        });
        const title = new Gtk.Label({
            label: _('Picture Desktop Widget Remake'),
            xalign: 0,
            wrap: true,
        });
        title.add_css_class('title-2');
        const subtitle = new Gtk.Label({
            label: _('Version %s').format(this._getExtensionVersion()),
            xalign: 0,
            wrap: true,
        });
        subtitle.add_css_class('dim-label');
        const credits = new Gtk.Label({
            label: _(
                'Maintained by: Maximilian Rosenbaum, Elias-Leander Ahlers\nOriginal creator: GaszokS (Picture Desktop Widget)'
            ),
            xalign: 0,
            wrap: true,
        });

        const supportActions = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: SPACING_XS,
            halign: Gtk.Align.END,
        });
        const buyMeACoffeeButton = this._createActionButton(
            _('Buy Me a Coffee'),
            'emblem-favorite-symbolic',
            'image-frame-action-button'
        );
        buyMeACoffeeButton.connect('clicked', () => {
            this._openExternalUrl('https://buymeacoffee.com/MaximilianRosenbaum');
        });

        const debugSupportButton = this._createActionButton(
            _('Debug Support'),
            'emblem-favorite-symbolic',
            'image-frame-action-button'
        );
        debugSupportButton.connect('clicked', () => {
            this._showSupportPreview(window);
        });

        supportActions.append(buyMeACoffeeButton);
        supportActions.append(debugSupportButton);

        const actions = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: SPACING_XS,
            halign: Gtk.Align.END,
        });
        const detailsButton = this._createActionButton(
            _('Details'),
            'dialog-information-symbolic',
            'image-frame-action-button'
        );
        detailsButton.connect('clicked', () => {
            dialog.close();
            this._showAboutDetails(window);
        });

        const developerOutputButton = this._createActionButton(
            _('Developer Output'),
            'utilities-terminal-symbolic',
            'image-frame-action-button'
        );
        developerOutputButton.connect('clicked', () => {
            this._showDeveloperOutput(window);
        });

        actions.append(detailsButton);
        actions.append(developerOutputButton);
        content.append(title);
        content.append(subtitle);
        content.append(credits);
        content.append(supportActions);
        content.append(actions);
        dialog.set_child(content);
        dialog.present();
    }

    // Show a large interactive heart prototype before integrating it into the support link.
    _showSupportPreview(window) {
        const preview = new Gtk.Window({
            title: _('Support Button Preview (20x)'),
            transient_for: window,
            modal: true,
            resizable: false,
            default_width: 320,
            default_height: 340,
        });
        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_SM,
            margin_top: SPACING_MD,
            margin_bottom: SPACING_MD,
            margin_start: SPACING_MD,
            margin_end: SPACING_MD,
            halign: Gtk.Align.CENTER,
        });
        const drawingArea = new Gtk.DrawingArea({
            content_width: 240,
            content_height: 240,
            halign: Gtk.Align.CENTER,
        });
        let pointerX = 120;
        let pointerY = 120;

        drawingArea.set_draw_func((_area, cr, width, height) => {
            const size = Math.min(200, width - 12, height - 12);
            const left = (width - size) / 2;
            const top = (height - size) / 2;
            const appendHeartPath = () => {
                cr.newPath();
                const x = left;
                const y = top;
                const heartSize = size;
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
            };

            appendHeartPath();
            const highlight = new Cairo.RadialGradient(
                pointerX, pointerY, 0,
                pointerX, pointerY, size * 0.78
            );
            highlight.addColorStopRGBA(0, 1, 0.95, 0.98, 1);
            highlight.addColorStopRGBA(0.15, 1, 0.1, 0.42, 1);
            highlight.addColorStopRGBA(0.45, 0.96, 0.02, 0.28, 1);
            highlight.addColorStopRGBA(0.75, 0.57, 0, 0.16, 1);
            highlight.addColorStopRGBA(1, 0.17, 0, 0.05, 1);
            cr.setLineWidth(10);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setSource(highlight);
            cr.stroke();

            appendHeartPath();
            cr.setSourceRGBA(0.58, 0, 0.16, 1);
            cr.fill();
        });

        const motionController = new Gtk.EventControllerMotion();
        motionController.connect('motion', (_controller, x, y) => {
            pointerX = x;
            pointerY = y;
            drawingArea.queue_draw();
        });
        drawingArea.add_controller(motionController);

        const supportLabel = new Gtk.Label({ label: _('Support') });
        supportLabel.add_css_class('title-1');
        const instructions = new Gtk.Label({
            label: _('Move the pointer over the heart to move its rim light.'),
            wrap: true,
            justify: Gtk.Justification.CENTER,
        });
        instructions.add_css_class('dim-label');
        content.append(drawingArea);
        content.append(supportLabel);
        content.append(instructions);
        preview.set_child(content);
        preview.present();
    }

    // Show the usage summary and supported image formats.
    _showAboutDetails(window) {
        const dialog = new Gtk.Window({
            title: _('Details'),
            transient_for: window,
            modal: true,
            default_width: 560,
            default_height: 340,
        });

        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: SPACING_SM,
            margin_top: SPACING_MD,
            margin_bottom: SPACING_MD,
            margin_start: SPACING_MD,
            margin_end: SPACING_MD,
        });
        const detailsText = new Gtk.Label({
            label: _(
                '<b>Image Frames</b>\nCreate multiple desktop frames that display random images from your selected folders.\n\n<b>How to use</b>\nAdd a frame from the dashboard, open its settings, and configure folder, size, position, rounding, and refresh interval.\n\n<b>Supported formats</b>\nJPEG, PNG, GIF, BMP, WebP, SVG.'
            ),
            use_markup: true,
            xalign: 0,
            wrap: true,
        });
        const actions = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: SPACING_XS,
            halign: Gtk.Align.END,
        });
        const issueButton = this._createActionButton(
            _('Report an Issue'),
            'dialog-warning-symbolic',
            'image-frame-action-button'
        );
        issueButton.connect('clicked', () => {
            this._openExternalUrl('https://github.com/ZeysMockingjay/Picture-desktop-widget-remake/issues');
        });
        actions.append(issueButton);
        content.append(detailsText);
        content.append(actions);
        dialog.set_child(content);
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

    // Keep the settings page heading in sync with the active frame.
    _syncActiveFrameHeaders(profile) {
        if (this._settingsHeaderTitle)
            this._settingsHeaderTitle.set_label(profile?.name || _('Image Frames'));
        if (this._settingsHeaderSubtitle)
            this._settingsHeaderSubtitle.set_label(
                _('Adjust the folder, size, position, rounding, and refresh interval.')
            );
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

    // Refresh labels and status on one dashboard tile after an edit.
    _updateFrameTile(profile) {
        const tile = this._frameCards.get(profile.id);
        if (!tile)
            return;
        if (tile._titleLabel)
            tile._titleLabel.set_label(profile.name || _('Image frame'));
        if (tile._statusLabel)
            tile._statusLabel.set_label(profile.visible === false ? _('Hidden') : _('Visible'));
        if (tile._subtitleLabel)
            tile._subtitleLabel.set_label(profile.id === this._activeProfileId ? _('Open its settings') : _('Tap to edit'));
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
                width_request: FRAME_TILE_SIZE + (FRAME_TILE_PADDING * 2),
                height_request: FRAME_TILE_SIZE + (FRAME_TILE_PADDING * 2),
            });
            child.set_child(addTile);
            /* Ensure the FlowBoxChild cell exactly matches the visual tile
             * size (tile size + internal padding). This avoids FlowBox cells
             * being wider than the tile and creating a larger clickable area
             * to the right of the visual button. */
            this._frameDashboardFlow.insert(child, -1);
        }

        for (const profile of this._profiles) {
            const tile = this._buildFrameTile({ profile, isActive: profile.id === this._activeProfileId });
            this._frameCards.set(profile.id, tile);
            {
                const child = new Gtk.FlowBoxChild({
                    hexpand: false,
                    halign: Gtk.Align.CENTER,
                    width_request: FRAME_TILE_SIZE + (FRAME_TILE_PADDING * 2),
                    height_request: FRAME_TILE_SIZE + (FRAME_TILE_PADDING * 2),
                });
                child.set_child(tile);
                /* Force the FlowBoxChild to the exact tile footprint so the
                 * interactive cell matches the visible button bounds. */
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
            width_request: FRAME_TILE_SIZE,
            height_request: FRAME_TILE_SIZE,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            hexpand: false,
            vexpand: false,
        });
        tile.set_has_frame(true);
        tile.add_css_class('frame-tile');
        if (isAdd)
            tile.add_css_class('suggested-action');
        if (isActive)
            tile.add_css_class('frame-selected');

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: FRAME_TILE_SPACING,
            margin_top: FRAME_TILE_PADDING,
            margin_bottom: FRAME_TILE_PADDING,
            margin_start: FRAME_TILE_PADDING,
            margin_end: FRAME_TILE_PADDING,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            vexpand: false,
        });
        const icon = new Gtk.Image({
            icon_name: isAdd ? 'list-add-symbolic' : 'folder-pictures-symbolic',
            pixel_size: 34,
            halign: Gtk.Align.CENTER,
        });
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
        const status = new Gtk.Label({
            label: isAdd ? '' : (profile.visible === false ? _('Hidden') : _('Visible')),
            xalign: 0.5,
            justify: Gtk.Justification.CENTER,
            wrap: true,
        });
        status.set_halign(Gtk.Align.CENTER);
        if (!isAdd)
            status.add_css_class('caption');

        box.append(icon);
        box.append(title);
        box.append(subtitle);
        if (!isAdd)
            box.append(status);
        tile.set_child(box);
        tile._titleLabel = title;
        tile._subtitleLabel = subtitle;
        tile._statusLabel = status;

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
        }

        return tile;
    }

    _installFrameTileStyles() {
        // Provide small CSS tweaks for selected tiles. Ensures a consistent
        // visual treatment across themes.
        if (this._frameTileStyleProvider)
            return;

        this._frameTileStyleProvider = new Gtk.CssProvider();
        const css = `
            .frame-tile {
                min-width: ${FRAME_TILE_SIZE}px;
                min-height: ${FRAME_TILE_SIZE}px;
                padding: 0;
                border-radius: 12px;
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