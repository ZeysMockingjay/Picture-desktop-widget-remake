// The window of the welcome guide: pages with moving pictures, one after another.
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const WIDTH = 720;
const HEIGHT = 640;

function createLabel(label, properties) {
    return new Gtk.Label({ label, wrap: true, justify: Gtk.Justification.CENTER, ...properties });
}

/**
 * @param {Gtk.Widget} top - picture or something else above the text
 * @param {string} title
 * @param {string} text
 * @param {Gtk.Widget[]} more - below the text
 */
export function createPage(top, title, text, ...more) {
    const page = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        hexpand: true,
        valign: Gtk.Align.CENTER,
        margin_start: 24,
        margin_end: 24,
    });
    page.append(top);
    page.append(createLabel(title, { margin_top: 24, css_classes: ['title-2'] }));
    page.append(createLabel(text, { margin_top: 10, max_width_chars: 60, halign: Gtk.Align.CENTER }));
    more.forEach(widget => page.append(widget));
    // Pictures that move while the page is shown
    page.pictures = top.pictures ?? (top.play ? [top] : []);
    return page;
}

/**
 * Page with a card for each design. The chosen one is used right away.
 *
 * @param {{ value: string, label: string, text: string, picture: Gtk.Widget }[]} designs
 * @param {string} selected - value of the current design
 * @param {Function} onChosen - called with the value of another one
 * @param {string} hint - text below the title
 */
export function createDesignPage(designs, selected, onChosen,
    hint = _('You see it right away, and can change every detail in the settings.')) {
    const cards = new Gtk.Box({ spacing: 16, homogeneous: true });
    let group = null;
    for (const { value, label, text, picture } of designs) {
        const content = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
        content.append(picture);
        content.append(createLabel(label, { margin_top: 12, css_classes: ['heading'] }));
        content.append(createLabel(text, {
            margin_top: 4, max_width_chars: 30, css_classes: ['caption', 'dim-label'],
        }));
        const card = new Gtk.ToggleButton({
            child: content, group, active: value === selected, css_classes: ['design-card'],
        });
        card.update_property([Gtk.AccessibleProperty.LABEL], [`${label}: ${text}`]);
        card.connect('toggled', () => {
            if (card.active)
                onChosen(value);
        });
        group ??= card;
        cards.append(card);
    }
    cards.pictures = designs.map(({ picture }) => picture);
    return createPage(cards, _('Choose a design'), hint);
}

/**
 * @param {Gtk.Window} parent
 * @param {string} title
 * @param {Gtk.Widget[]} pages - from createPage()
 * @param {Function} onClosed
 */
export function showGuide(parent, title, pages, onClosed = () => {}) {
    const window = new Adw.Window({
        title,
        transient_for: parent,
        modal: true,
        resizable: false,
        default_width: WIDTH,
        default_height: HEIGHT,
    });
    const carousel = new Adw.Carousel({ allow_scroll_wheel: false, spacing: 24 });
    pages.forEach(page => carousel.append(page));
    const skip = new Gtk.Button({ label: _('Skip') });
    skip.connect('clicked', () => window.close());
    const header = new Adw.HeaderBar({ show_title: false, show_end_title_buttons: false });
    header.pack_end(skip);

    const back = new Gtk.Button({ label: _('Back'), css_classes: ['pill'] });
    const next = new Gtk.Button({ css_classes: ['pill', 'suggested-action'] });
    let index = 0;
    const show = newIndex => {
        index = newIndex;
        const isLast = index === pages.length - 1;
        // Keeps its place, so that the other buttons don't move.
        back.opacity = index ? 1 : 0;
        back.sensitive = index > 0;
        skip.visible = !isLast;
        next.label = isLast ? _('Done') : _('Next');
        pages.forEach((page, i) => page.pictures.forEach(picture => {
            if (i === index)
                picture.play();
            else
                picture.stop();
        }));
    };
    const go = step => {
        if (index + step === pages.length) {
            window.close();
            return;
        }
        show(index + step);
        carousel.scroll_to(pages[index], true);
    };
    back.connect('clicked', () => go(-1));
    next.connect('clicked', () => go(1));
    // Also moved by touch.
    carousel.connect('page-changed', (_carousel, page) => {
        if (page !== index)
            show(page);
    });
    show(0);

    const view = new Adw.ToolbarView({ content: carousel });
    view.add_top_bar(header);
    view.add_bottom_bar(new Gtk.CenterBox({
        start_widget: back,
        center_widget: new Adw.CarouselIndicatorDots({ carousel }),
        end_widget: next,
        margin_top: 18,
        margin_bottom: 18,
        margin_start: 24,
        margin_end: 24,
    }));
    window.content = view;
    window.default_widget = next;
    next.grab_focus();

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_controller, key) => {
        if (key !== Gdk.KEY_Escape)
            return Gdk.EVENT_PROPAGATE;
        window.close();
        return Gdk.EVENT_STOP;
    });
    window.add_controller(keys);
    window.connect('close-request', () => {
        pages.forEach(page => page.pictures.forEach(picture => picture.stop()));
        onClosed();
        return false;
    });
    window.present();
    return window;
}
