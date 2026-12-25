// SPDX-License-Identifier: GPL-2.0-or-later
// Picture Desktop Widget Remake, maintained by Maximilian Rosenbaum.
// Based on Picture Desktop Widget by GaszokS:
// https://github.com/GaszokS/Picture-desktop-widget
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { ImageCache } from './lib/cache.js';
import { Frame } from './lib/frame.js';
import { PointerService } from './lib/pointerService.js';
import { PointerWatch } from './lib/pointerWatch.js';
import { createProfile, loadProfiles, saveProfiles } from './lib/profiles.js';

export default class PictureDesktopWidgetExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._imageCache = new ImageCache(`${this.path}/lib/scaleImage.js`);
        this._frames = new Map();
        // Deleted frames that are still fading out.
        this._removedFrames = new Set();

        if (loadProfiles(this._settings).length === 0)
            saveProfiles(this._settings, [createProfile({ name: _('Default widget') })]);
        this._updateFrames();

        this._settings.connectObject(
            'changed::widget-profiles', () => this._updateFrames(), this
        );
        this._pointerService = new PointerService();
        this._pointerWatch = new PointerWatch((x, y) => {
            for (const frame of this._frames.values())
                frame.setPointer(x, y);
        });
    }

    disable() {
        this._pointerWatch.destroy();
        this._pointerWatch = null;
        this._pointerService.destroy();
        this._pointerService = null;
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
                profile, this._imageCache, () => this._getReservedPaths(id)
            );
            this._frames.set(id, frame);
            Main.layoutManager._backgroundGroup.add_child(frame.actor);
        }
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
