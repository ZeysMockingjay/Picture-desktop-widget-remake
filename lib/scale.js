// Styles are in logical pixels, but the sizes of actors in those of the desktop.
// These differ with a display scale of 200% on X11 and older versions of GNOME.
import St from 'gi://St';

export const getScaleFactor = () =>
    St.ThemeContext.get_for_stage(global.stage).scale_factor;

/** A logical size in the pixels of the desktop. */
export const scaled = size => size * getScaleFactor();
