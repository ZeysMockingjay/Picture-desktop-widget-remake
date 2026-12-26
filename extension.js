// SPDX-License-Identifier: GPL-2.0-or-later
// Picture Desktop Widget Remake, maintained by Maximilian Rosenbaum.
// Based on Picture Desktop Widget by GaszokS:
// https://github.com/GaszokS/Picture-desktop-widget
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { ImageCache } from './lib/cache.js';
import { EditMode } from './lib/editMode.js';
import { Frame } from './lib/frame.js';
import { PointerWatch } from './lib/pointerWatch.js';
import { PrefsService } from './lib/prefsService.js';
import { createProfile, loadProfiles, saveProfiles } from './lib/profiles.js';

export default class PictureDesktopWidgetExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._imageCache = new ImageCache(`${this.path}/lib/scaleImage.js`);
        this._frames = new Map();
        // Deleted frames that are still fading out.
        this._removedFrames = new Set();
        this._editMode = null;
        this._pointerWatch = null;

        if (loadProfiles(this._settings).length === 0)
            saveProfiles(this._settings, [createProfile({ name: _('Default widget') })]);
        this._updateFrames();

        this._settings.connectObject(
            'changed::widget-profiles', () => this._updateFrames(), this
        );
        const adaptFrames = () => {
            for (const frame of this._frames.values())
                frame.adaptToMonitors();
        };
        Main.layoutManager.connectObject('monitors-changed', adaptFrames, this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', adaptFrames, this);
        this._prefsService = new PrefsService((window, id) => this._startEditing(window, id));
    }

    disable() {
        this._pointerWatch?.destroy();
        this._pointerWatch = null;
        this._prefsService.destroy();
        this._prefsService = null;
        this._stopEditing();
        Main.layoutManager.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._themeContext = null;
        this._settings.disconnectObject(this);
        this._settings = null;

        for (const frame of [...this._frames.values(), ...this._removedFrames])
            frame.destroy();
        this._frames = null;
        this._removedFrames = null;
        this._imageCache.destroy();
        this._imageCache = null;
    }

    _updateFrames() {
        const profiles = new Map(
            loadProfiles(this._settings).map(profile => [profile.id, profile])
        );

        for (const [id, frame] of this._frames) {
            if (profiles.has(id))
                continue;
            this._frames.delete(id);
            this._removedFrames.add(frame);
            frame.fadeOutAndDestroy(() => this._removedFrames?.delete(frame));
        }

        for (const [id, profile] of profiles) {
            const existing = this._frames.get(id);
            if (existing) {
                existing.update(profile);
                continue;
            }
            const frame = new Frame(
                profile, this._imageCache, `${this.path}/lib/playMedia.js`,
                () => this._getReservedPaths(id)
            );
            this._frames.set(id, frame);
            Main.layoutManager._backgroundGroup.add_child(frame.actor);
        }
        this._updatePointerWatch();
    }

    // Only look for the pointer while there is a light that follows it.
    _updatePointerWatch() {
        const isNeeded = [...this._frames.values()].some(
            ({ profile }) => profile.visible && profile.highlight
        );
        if (isNeeded) {
            this._pointerWatch ??= new PointerWatch((x, y) => {
                for (const frame of this._frames.values())
                    frame.setPointer(x, y);
            });
        } else {
            this._pointerWatch?.destroy();
            this._pointerWatch = null;
        }
    }

    _startEditing(prefsWindow, selectedId) {
        if (this._editMode)
            return;
        Main.overview.hide();
        const activatePrefs = () => {
            // It may have been closed in the meantime.
            if (prefsWindow.get_compositor_private())
                Main.activateWindow(prefsWindow);
        };
        this._editMode = new EditMode([...this._frames.values()], {
            selected: this._frames.get(selectedId),
            settings: this._settings,
            onChanged: (frame, changes) => {
                saveProfiles(this._settings, loadProfiles(this._settings).map(
                    profile => profile.id === frame.profile.id
                        ? { ...profile, ...changes }
                        : profile
                ));
            },
            onDone: () => {
                this._stopEditing();
                activatePrefs();
            },
        });
        // Something else, such as a menu that is open, holds on to the input.
        if (!this._editMode.hasInput) {
            this._stopEditing();
            activatePrefs();
        }
    }

    _stopEditing() {
        this._editMode?.destroy();
        this._editMode = null;
    }

    _getReservedPaths(exceptId) {
        const paths = new Set();
        for (const [id, frame] of this._frames) {
            if (id !== exceptId)
                frame.shownPaths.forEach(path => paths.add(path));
        }
        for (const frame of this._removedFrames)
            frame.shownPaths.forEach(path => paths.add(path));
        paths.delete(null);
        return paths;
    }
}
