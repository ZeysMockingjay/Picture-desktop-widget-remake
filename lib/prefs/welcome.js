// The welcome guide: the look of the frames, and what to do first.
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { createDesignPage, createPage, showGuide } from './guide.js';
import { createLogo } from './logo.js';
import { createArrangePicture, createDesignPicture, createFolderPicture } from './welcomePictures.js';

/**
 * @param {Gtk.Window} parent
 * @param {string} design - the current one, see DESIGNS
 * @param {Function} onDesign - called with the name of another one
 */
export function showWelcome(parent, design, onDesign) {
    const logo = createLogo(150);
    logo.set({ margin_top: 56, margin_bottom: 44 });
    return showGuide(parent, _('Welcome'), [
        createPage(logo, _('Welcome'),
            _('Your favourite pictures, GIFs and videos, in frames on your desktop.\nThree short steps, and the first one hangs.')),
        createDesignPage([
            {
                value: 'gnome',
                label: _('GNOME'),
                text: _('Only your picture, like in the rest of your desktop'),
                picture: createDesignPicture(false, _('A picture with a plain edge')),
            },
            {
                value: 'highlight',
                label: _('Highlight'),
                text: _('With a fine line and a soft light that follow your pointer'),
                picture: createDesignPicture(true, _('A picture with a bright line on its edge')),
            },
        ], design, onDesign, _('For all your frames. You can change every detail of each one in the settings.')),
        createPage(
            createFolderPicture(_('Pictures from a folder appear in a frame, one after the other')),
            _('Choose your pictures'),
            _('Click a frame in the settings and choose a folder. A new picture comes as often as you like.')),
        createPage(
            createArrangePicture(_('The pointer moves a frame and changes its size')),
            _('Hang them up'),
            _('With “Move and resize on the desktop”, you drag the real frames to their place. A grid helps you to line them up.')),
    ]);
}
