// The pictures and videos of a folder, with ticks for the ones to show.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { sortNaturally } from '../folderScanner.js';
import { ImageFolder } from '../imageFolder.js';
import { isVideo } from '../mediaTypes.js';

const COLUMNS = 6;
const WIDTH = 108;
const HEIGHT = 76;
// Including the space around the picture.
const ROW_HEIGHT = HEIGHT + 8;
const EXPANDED_HEIGHT = 420;

/** One picture; clicking it leaves it out or brings it back. */
class Cell {
    constructor(onToggled) {
        this.name = null;
        this.cancellable = null;
        this._updating = false;

        this.picture = new Gtk.Picture({ content_fit: Gtk.ContentFit.COVER });
        this._tick = new Gtk.Image({
            icon_name: 'object-select-symbolic',
            pixel_size: 14,
            halign: Gtk.Align.END,
            valign: Gtk.Align.START,
            css_classes: ['picture-tick'],
        });
        this._kind = new Gtk.Label({
            halign: Gtk.Align.START,
            valign: Gtk.Align.END,
            css_classes: ['picture-kind'],
        });
        // The picture on top gets the size of the empty box.
        const overlay = new Gtk.Overlay({
            child: new Gtk.Box({ width_request: WIDTH, height_request: HEIGHT }),
            overflow: Gtk.Overflow.HIDDEN,
            css_classes: ['strip-picture'],
        });
        for (const child of [this.picture, this._kind, this._tick])
            overlay.add_overlay(child);
        this.button = new Gtk.ToggleButton({
            child: overlay,
            halign: Gtk.Align.CENTER,
            css_classes: ['flat', 'picture-cell'],
        });
        this.button.connect('toggled', () => {
            this._tick.opacity = this.button.active ? 1 : 0;
            if (!this._updating)
                onToggled(this.name, this.button.active);
        });
    }

    setName(name) {
        this.name = name;
        this.picture.paintable = null;
        this.button.tooltip_text = name;
        this.button.update_property([Gtk.AccessibleProperty.LABEL], [name]);
        const animated = /\.gif$/i.test(name);
        this._kind.visible = animated || isVideo(name);
        this._kind.label = animated ? _('GIF') : _('Video');
    }

    setShown(shown) {
        this._updating = true;
        this.button.active = shown;
        this._tick.opacity = shown ? 1 : 0;
        this._updating = false;
    }
}

export class PictureBrowser {
    /**
     * @param {ImageCache} imageCache
     * @param {object} callbacks
     * @param {Function} callbacks.onUpdated - called with all file names, or null
     *     while they are looked up, and whether the folder is missing
     * @param {Function} callbacks.onTexture - called with every loaded preview
     * @param {Function} callbacks.onChanged - called with the names to leave out
     */
    constructor(imageCache, callbacks) {
        this._imageCache = imageCache;
        this._callbacks = callbacks;
        this._path = null;
        this._folder = null;
        this._files = [];
        this._excluded = new Set();
        this._cells = new Map();

        this._names = new Gtk.StringList();
        this._shown = new Gtk.SliceListModel({ model: this._names, size: COLUMNS });
        this._factory = new Gtk.SignalListItemFactory();
        this._factoryIds = this._connectFactory();
        const grid = new Gtk.GridView({
            model: new Gtk.NoSelection({ model: this._shown }),
            factory: this._factory,
            min_columns: COLUMNS,
            max_columns: COLUMNS,
            css_classes: ['picture-grid'],
        });
        this._scrolled = new Gtk.ScrolledWindow({
            child: grid,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        });

        this._expander = new Gtk.ToggleButton({ css_classes: ['frame-action-button'] });
        this._expander.connect('toggled', () => this._updateExpanded());
        const all = this._createBulkButton(_('Tick all'), () => []);
        const none = this._createBulkButton(_('Untick all'), () => this._files);
        this._bulk = new Gtk.Box({ spacing: 8 });
        this._bulk.append(all);
        this._bulk.append(none);
        this._controls = new Gtk.Box({ spacing: 8, valign: Gtk.Align.CENTER });
        this._controls.append(this._bulk);
        this._controls.append(this._expander);
        const header = new Gtk.Box({ spacing: 8 });
        header.append(new Gtk.Label({
            label: _('Ticked pictures are shown. Click one to change it.'),
            xalign: 0,
            hexpand: true,
            wrap: true,
            css_classes: ['dim-label'],
        }));
        header.append(this._controls);

        this.widget = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
        });
        this.widget.append(header);
        this.widget.append(this._scrolled);
    }

    destroy() {
        this._folder?.destroy();
        for (const cell of this._cells.values())
            cell.cancellable?.cancel();
        // GTK takes the cells apart later, when nothing can react to it any more.
        this._factoryIds.forEach(id => this._factory.disconnect(id));
    }

    show({ imagePath, excluded }) {
        this._excluded = new Set(excluded);
        for (const cell of this._cells.values()) {
            if (cell.name)
                cell.setShown(!this._excluded.has(cell.name));
        }
        if (imagePath === this._path)
            return;
        this._path = imagePath;
        this._folder?.destroy();
        this._setFiles([]);
        this._expander.active = false;
        this._callbacks.onUpdated(imagePath ? null : [], false);
        // Also tells when something in the folder changes later.
        this._folder = imagePath ? new ImageFolder(imagePath, () => {
            this._setFiles(sortNaturally(this._folder.files));
            this._callbacks.onUpdated(this._files, this._folder.missing);
        }) : null;
    }

    _setFiles(files) {
        // Only replace what is different, so that the rest stays as it is.
        const previous = this._files;
        const shorter = Math.min(previous.length, files.length);
        let start = 0;
        while (start < shorter && files[start] === previous[start])
            start++;
        let end = 0;
        while (end < shorter - start && files.at(-1 - end) === previous.at(-1 - end))
            end++;
        this._files = files;
        this._names.splice(
            start, previous.length - start - end, files.slice(start, files.length - end)
        );
        this._controls.visible = files.length > COLUMNS;
        this._updateExpanded();
    }

    _updateExpanded() {
        const expanded = this._expander.active;
        this._shown.size = expanded ? Math.max(COLUMNS, this._files.length) : COLUMNS;
        const rows = Math.ceil(this._shown.get_n_items() / COLUMNS);
        this._scrolled.height_request = Math.min(EXPANDED_HEIGHT, rows * ROW_HEIGHT);
        this._bulk.visible = expanded;
        this._expander.label = expanded
            ? _('Show fewer')
            : _('Show all %d').format(this._files.length);
        if (!expanded)
            this._scrolled.vadjustment.value = 0;
    }

    _createBulkButton(label, getExcluded) {
        const button = new Gtk.Button({ label, css_classes: ['frame-action-button'] });
        button.connect('clicked', () => this._callbacks.onChanged([...getExcluded()]));
        return button;
    }

    // Only the pictures in view have a cell, however many there are.
    _connectFactory() {
        const connect = (signal, handler) =>
            this._factory.connect(signal, (_factory, item) => handler(item));
        return [
            connect('setup', item => {
                const cell = new Cell((name, shown) => this._setExcluded(name, !shown));
                item.activatable = false;
                item.child = cell.button;
                this._cells.set(item, cell);
            }),
            connect('bind', item => {
                const cell = this._cells.get(item);
                cell.setName(item.item.string);
                cell.setShown(!this._excluded.has(cell.name));
                this._loadPicture(cell).catch(logError);
            }),
            connect('unbind', item => {
                const cell = this._cells.get(item);
                cell.cancellable?.cancel();
                cell.name = null;
            }),
            connect('teardown', item => this._cells.delete(item)),
        ];
    }

    _setExcluded(name, isExcluded) {
        const excluded = new Set(this._excluded);
        if (isExcluded)
            excluded.add(name);
        else
            excluded.delete(name);
        // Forget files that are gone.
        this._callbacks.onChanged(this._files.filter(file => excluded.has(file)));
    }

    async _loadPicture(cell) {
        const cancellable = new Gio.Cancellable();
        cell.cancellable = cancellable;
        const { name } = cell;
        try {
            // Twice the size shown, to stay sharp on high resolution screens.
            const file = await this._imageCache.getImage(
                `${this._path}/${name}`, WIDTH * 2, HEIGHT * 2, cancellable
            );
            if (cancellable.is_cancelled())
                return;
            cell.picture.paintable =
                Gdk.Texture.new_for_pixbuf(GdkPixbuf.Pixbuf.new_from_file(file));
            this._callbacks.onTexture(cell.picture.paintable);
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.warn(`No preview of ${name}: ${error}`);
        }
    }
}
