import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { clamp } from '../arrange.js';
import { edgePath, getLightReach, strokeRimLight, WHITE } from '../drawing.js';
import { findFirstPicture } from '../folderScanner.js';
import { setCssClass } from './widgets.js';

const TILE_WIDTH = 360;
const TILE_HEIGHT = 250;
const ICON_SIZE = 34;
const THUMBNAIL_WIDTH = 336;
const THUMBNAIL_HEIGHT = 160;

// Outline that lights up near the pointer, and is invisible otherwise.
function createRim(cornerRadius, getColor) {
    const rim = new Gtk.DrawingArea({ can_target: false });
    let light = null;
    rim.setLight = point => {
        if (!point && !light)
            return;
        light = point;
        rim.queue_draw();
    };
    rim.set_draw_func((_area, cr, width, height) => {
        if (light) {
            edgePath(cr, 0, 0, width, height, cornerRadius);
            strokeRimLight(cr, getColor(), light, getLightReach(width, height));
        }
        cr.$dispose();
    });
    return rim;
}

function getAccentColor(widget) {
    const context = widget.get_style_context();
    const [found, accent] = context.lookup_color('accent_bg_color');
    const { red, green, blue } = found ? accent : context.get_color();
    return [red, green, blue];
}

function createTileButton(...children) {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
        margin_top: 8,
        margin_bottom: 8,
        margin_start: 12,
        margin_end: 12,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });
    children.forEach(child => box.append(child));
    return new Gtk.Button({
        child: new Gtk.Overlay({ child: box }),
        width_request: TILE_WIDTH,
        height_request: TILE_HEIGHT,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        css_classes: ['frame-tile'],
    });
}

function createTitle(label) {
    return new Gtk.Label({
        label,
        ellipsize: Pango.EllipsizeMode.END,
        css_classes: ['title-3'],
    });
}

export function createAddTile(onClicked) {
    const button = createTileButton(
        new Gtk.Image({ icon_name: 'list-add-symbolic', pixel_size: ICON_SIZE }),
        createTitle(_('Add a frame'))
    );
    button.connect('clicked', onClicked);
    return button;
}

/** Dashboard tile showing the name and first image of a frame. */
export class FrameTile {
    constructor(profile, imageCache, onClicked) {
        this._imageCache = imageCache;
        this._profile = null;
        this._thumbnail = null;
        this._cancellable = null;

        this._title = createTitle('');
        this._folderName = new Gtk.Label({ ellipsize: Pango.EllipsizeMode.MIDDLE });
        const folder = new Gtk.Box({
            spacing: 6,
            halign: Gtk.Align.CENTER,
            css_classes: ['dim-label'],
        });
        folder.append(new Gtk.Image({ icon_name: 'folder-symbolic' }));
        folder.append(this._folderName);
        this._icon = new Gtk.Image({
            icon_name: 'folder-pictures-symbolic',
            pixel_size: ICON_SIZE,
        });
        this._hiddenIcon = new Gtk.Image({
            icon_name: 'view-conceal-symbolic',
            pixel_size: 18,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            can_target: false,
            css_classes: ['frame-hidden-icon'],
        });
        this._picture = new Gtk.Picture({ content_fit: Gtk.ContentFit.COVER });
        // Gives the picture, which is laid on top, a fixed size.
        this._space = new Gtk.Box({
            width_request: THUMBNAIL_WIDTH,
            height_request: THUMBNAIL_HEIGHT,
        });
        this._overlay = new Gtk.Overlay({
            child: this._icon,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            overflow: Gtk.Overflow.HIDDEN,
            css_classes: ['frame-thumbnail'],
        });

        // Outside the picture's rounded clip, which would cut into the line.
        this._thumbnailRim = createRim(7, () => WHITE);
        const framed = new Gtk.Overlay({
            child: this._overlay,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });
        framed.add_overlay(this._thumbnailRim);

        this.button = createTileButton(framed, this._title, folder);
        this.button.connect('clicked', onClicked);
        this._rim = createRim(12, () => getAccentColor(this.button));
        this.button.child.add_overlay(this._rim);
        this._overlay.add_overlay(this._picture);
        this._overlay.add_overlay(this._hiddenIcon);

        this.update(profile);
    }

    destroy() {
        this._cancellable?.cancel();
    }

    setSelected(selected) {
        setCssClass(this.button, 'frame-selected', selected);
    }

    update(profile) {
        this._title.label = profile.name || _('Frame');
        this._folderName.label = profile.imagePath
            ? GLib.path_get_basename(profile.imagePath)
            : _('No folder chosen');
        this._hiddenIcon.visible = !profile.visible;

        const previous = this._profile;
        // A copy, because the settings change the original.
        this._profile = { ...profile };
        const changed = (...keys) => !previous ||
            keys.some(key => `${previous[key]}` !== `${profile[key]}`);
        if (changed('imagePath', 'excluded')) {
            this._thumbnail = null;
            this._showThumbnail();
            this._loadThumbnail().catch(logError);
        } else if (changed('visible', 'outline')) {
            this._showThumbnail();
        }
    }

    /** Light the rims near a point in the window; null turns them off. */
    setPointer(window, point) {
        const [hasBounds, bounds] = this.button.compute_bounds(window);
        const inside = point && hasBounds &&
            point.x >= bounds.get_x() &&
            point.x <= bounds.get_x() + bounds.get_width() &&
            point.y >= bounds.get_y() &&
            point.y <= bounds.get_y() + bounds.get_height();
        for (const rim of [this._rim, this._thumbnailRim]) {
            const [ok, area] = rim.compute_bounds(window);
            rim.setLight(inside && ok ? {
                x: clamp(point.x - area.get_x(), 0, area.get_width()),
                y: clamp(point.y - area.get_y(), 0, area.get_height()),
            } : null);
        }
    }

    async _loadThumbnail() {
        this._cancellable?.cancel();
        const profile = this._profile;
        if (!profile.imagePath)
            return;
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        try {
            const source = await findFirstPicture(profile, cancellable);
            if (!source)
                return;
            // Twice the size shown, to stay sharp on high resolution screens.
            const path = await this._imageCache.getImage(
                source, THUMBNAIL_WIDTH * 2, THUMBNAIL_HEIGHT * 2, cancellable
            );
            if (cancellable.is_cancelled())
                return;
            this._thumbnail = GdkPixbuf.Pixbuf.new_from_file(path);
            this._showThumbnail();
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.warn(`No thumbnail for ${profile.imagePath}: ${error}`);
        }
    }

    _showThumbnail() {
        const hasThumbnail = !!this._thumbnail;
        this._overlay.child = hasThumbnail ? this._space : this._icon;
        this._picture.visible = hasThumbnail;
        this._thumbnailRim.visible = hasThumbnail;
        setCssClass(this._overlay, 'outlined', hasThumbnail && this._profile.outline);
        if (!hasThumbnail)
            return;
        let image = this._thumbnail;
        if (!this._profile.visible) {
            image = image.copy();
            this._thumbnail.saturate_and_pixelate(image, 0, false);
        }
        this._picture.paintable = Gdk.Texture.new_for_pixbuf(image);
    }
}
