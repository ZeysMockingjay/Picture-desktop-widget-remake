// Controls that show what a setting does instead of asking for a number.
import Cairo from 'cairo';
import Gtk from 'gi://Gtk';

import { edgePath, roundedRectangle, WHITE } from '../drawing.js';

const DRAWING_WIDTH = 46;
const DRAWING_HEIGHT = 34;

/** Small drawing in the text color; `draw` gets the context and middle point. */
function createDrawing(draw) {
    const area = new Gtk.DrawingArea({
        content_width: DRAWING_WIDTH,
        content_height: DRAWING_HEIGHT,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    });
    area.set_draw_func((_area, cr) => {
        const { red, green, blue, alpha } = area.get_color();
        cr.setSourceRGBA(red, green, blue, alpha);
        cr.setLineWidth(2);
        draw(cr, DRAWING_WIDTH / 2, DRAWING_HEIGHT / 2);
        cr.$dispose();
    });
    return area;
}

/** Outline of a frame; `radius` is 0 to 1. */
export function createShapeDrawing(ratio, radius = 0.2, size = 24) {
    // Same area for every shape, but never too wide or tall for the drawing.
    const scale = Math.min(
        size * Math.sqrt(ratio), DRAWING_WIDTH - 2, (DRAWING_HEIGHT - 2) * ratio
    );
    const width = scale;
    const height = scale / ratio;
    return createDrawing((cr, x, y) => {
        roundedRectangle(
            cr, x - width / 2, y - height / 2, width, height,
            radius * Math.min(width, height) / 2
        );
        cr.stroke();
    });
}

/** Small picture with a highlight line, exaggerated to be seen at this size. */
export function createLineDrawing({ lineWidth = 0, lineStrength = 0 }) {
    return createDrawing((cr, x, y) => {
        const box = [x - 21, y - 15, 42, 30, 8];
        roundedRectangle(cr, ...box);
        const sky = new Cairo.LinearGradient(0, y - 15, 0, y + 15);
        sky.addColorStopRGBA(0, 0.2, 0.44, 0.68, 1);
        sky.addColorStopRGBA(1, 0.12, 0.5, 0.5, 1);
        cr.setSource(sky);
        cr.fill();
        if (!lineStrength)
            return;
        edgePath(cr, ...box, lineWidth * 1.75);
        cr.setSourceRGBA(...WHITE, Math.min(1, lineStrength / 100 * 2.8));
        cr.stroke();
    });
}

/**
 * Row of buttons of which one is selected.
 * @param {{value: *, label: string, child: Gtk.Widget}[]} options
 * @param {Function} onChosen - called with the value of a clicked button
 */
export function createChoice(options, onChosen) {
    const widget = new Gtk.Box({ spacing: 8, homogeneous: true });
    const buttons = options.map(({ value, label, child }) => {
        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });
        if (child)
            content.append(child);
        content.append(new Gtk.Label({ label, css_classes: ['caption'] }));
        const button = new Gtk.ToggleButton({
            child: content,
            css_classes: ['choice-button'],
        });
        button.connect('clicked', () => {
            onChosen(value);
            select(value);
        });
        widget.append(button);
        return [value, button];
    });
    /** Mark a value; none of the buttons if it isn't one of the options. */
    const select = selected => {
        for (const [value, button] of buttons)
            button.active = value === selected;
    };
    return { widget, select };
}

/** The value in a list that is closest to a number, compared as proportions. */
export function findClosest(values, number) {
    const distance = value => Math.abs(Math.log((value + 1) / (number + 1)));
    return values.reduce((best, value) =>
        distance(value) < distance(best) ? value : best);
}
