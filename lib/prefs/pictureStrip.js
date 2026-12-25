import GdkPixbuf from 'gi://GdkPixbuf';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { scanFolder } from '../folderScanner.js';

const COUNT = 5;
const WIDTH = 108;
const HEIGHT = 72;

/** The first pictures of a folder in a row. */
export class PictureStrip {
    /** @param {Function} onLoaded - called with the number of pictures and some of them */
    constructor(imageCache, onLoaded) {
        this._imageCache = imageCache;
        this._onLoaded = onLoaded;
        this._path = null;
        this._cancellable = null;
        this.widget = new Gtk.Box({
            spacing: 8,
            halign: Gtk.Align.CENTER,
            margin_top: 12,
            margin_bottom: 12,
        });
    }

    destroy() {
        this._cancellable?.cancel();
    }

    setFolder(path) {
        if (path === this._path)
            return;
        this._path = path;
        this._load().catch(logError);
    }

    async _load() {
        this._cancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        const path = this._path;
        let files = [];
        try {
            if (path)
                ({ files } = await scanFolder(path, cancellable));
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.warn(`Unable to read ${path}: ${error}`);
        }
        if (cancellable.is_cancelled())
            return;

        this._clear();
        const pictures = files.slice(0, COUNT).map(() => this._addPicture());
        this.widget.visible = files.length > 0;
        const textures = [];
        this._onLoaded(files.length, textures);
        for (const [index, picture] of pictures.entries()) {
            try {
                const file = await this._imageCache.getImage(
                    `${path}/${files[index]}`, WIDTH * 2, HEIGHT * 2, cancellable
                );
                if (cancellable.is_cancelled())
                    return;
                picture.paintable =
                    Gdk.Texture.new_for_pixbuf(GdkPixbuf.Pixbuf.new_from_file(file));
                textures.push(picture.paintable);
                this._onLoaded(files.length, textures);
            } catch (error) {
                if (cancellable.is_cancelled())
                    return;
                console.warn(`No preview of ${files[index]}: ${error}`);
            }
        }
    }

    _clear() {
        let child;
        while ((child = this.widget.get_first_child()))
            this.widget.remove(child);
    }

    _addPicture() {
        const picture = new Gtk.Picture({ content_fit: Gtk.ContentFit.COVER });
        // The picture on top gets the size of the empty box.
        const frame = new Gtk.Overlay({
            child: new Gtk.Box({ width_request: WIDTH, height_request: HEIGHT }),
            overflow: Gtk.Overflow.HIDDEN,
            css_classes: ['strip-picture'],
        });
        frame.add_overlay(picture);
        this.widget.append(frame);
        return picture;
    }
}
