// What a frame shows when it has no picture.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

const MAX_TEXT_WIDTH = 320;
// Smaller frames only have room for the title.
const MIN_HEIGHT_FOR_ICON = 110;
const MIN_HEIGHT_FOR_DETAILS = 150;
const MIN_WIDTH_FOR_DETAILS = 130;

function createText(text, style) {
    const label = new St.Label({
        text,
        style: `text-align: center; ${style}`,
        x_align: Clutter.ActorAlign.CENTER,
    });
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}

/** Icon, title and details, as far as they fit into a frame of this logical size. */
export function createMessage(icon, title, details, width, height) {
    const scale = Math.max(0.75, Math.min(1.5, Math.min(width, height) / 260));
    const pixels = size => Math.round(size * scale);
    const box = new St.BoxLayout({
        style: `spacing: ${pixels(5)}px; color: white;` +
            `max-width: ${Math.round(Math.min(MAX_TEXT_WIDTH * scale, width * 0.84))}px;`,
        accessible_name: title,
    });
    box.layout_manager.orientation = Clutter.Orientation.VERTICAL;
    if (height >= MIN_HEIGHT_FOR_ICON) {
        const badge = new St.Bin({
            child: new St.Icon({ icon_name: icon, icon_size: pixels(26) }),
            style: 'background-color: rgba(255, 255, 255, 0.1); border-radius: 99px;' +
                `padding: ${pixels(13)}px; margin-bottom: ${pixels(8)}px;`,
            x_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(badge);
    }
    box.add_child(createText(title,
        `font-size: ${Math.max(13, pixels(16))}px; font-weight: bold;`));
    if (details && height >= MIN_HEIGHT_FOR_DETAILS && width >= MIN_WIDTH_FOR_DETAILS) {
        box.add_child(createText(details,
            `font-size: ${Math.max(11, pixels(12))}px; color: rgba(255, 255, 255, 0.7);`));
    }
    return box;
}
