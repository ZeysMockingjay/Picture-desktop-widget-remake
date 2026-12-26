// Moving pictures for the welcome guide: small scenes that repeat.
import Cairo from 'cairo';
import Gtk from 'gi://Gtk';

import { edgePath, roundedRectangle, strokeRimLight, WHITE } from '../drawing.js';

// Pictures are designed for this size.
export const WIDTH = 460;
export const HEIGHT = 230;
const SCALE = 1.25;
/** Size of the pictures on the cards for designs. */
export const CARD_WIDTH = 300;
export const CARD_HEIGHT = 176;
const LOOP_SECONDS = 4;

const getShare = (time, start, end) =>
    Math.min(1, Math.max(0, (time - start) / (end - start)));

/** How far something is between two moments, with a slow start and end. */
export function between(time, start, end) {
    const x = getShare(time, start, end);
    return x * x * (3 - 2 * x);
}

/** Starts fast and lands softly. */
export const land = (time, start, end) => 1 - (1 - getShare(time, start, end)) ** 5;

export const mix = (from, to, share) => from + (to - from) * share;

export function drawDesktop(cr, width = WIDTH, height = HEIGHT) {
    roundedRectangle(cr, 0, 0, width, height, 16);
    const desktop = new Cairo.LinearGradient(0, 0, width * 0.5, height);
    desktop.addColorStopRGBA(0, 0.33, 0.3, 0.74, 1);
    desktop.addColorStopRGBA(0.6, 0.23, 0.36, 0.72, 1);
    desktop.addColorStopRGBA(1, 0.15, 0.5, 0.66, 1);
    cr.setSource(desktop);
    cr.fill();
}

/**
 * @param {Cairo.Context} cr
 * @param {number} x - of its tip
 * @param {number} y - of its tip
 * @param {number} press - 0 to 1 while a click spreads
 * @param {number} hold - 0 to 1 while a button is held
 */
export function drawPointer(cr, x, y, press = 0, hold = 0) {
    if (press) {
        cr.arc(x, y, 6 + 14 * press, 0, 2 * Math.PI);
        cr.setSourceRGBA(...WHITE, 0.5 * (1 - press));
        cr.fill();
    }
    if (hold) {
        cr.arc(x, y, 13, 0, 2 * Math.PI);
        cr.setSourceRGBA(...WHITE, 0.35 * hold);
        cr.fill();
    }
    cr.save();
    cr.translate(x, y);
    cr.scale(1.25, 1.25);
    const points = [[0, 0], [0, 16], [4, 12.4], [6.8, 18.4], [9.4, 17.2], [6.7, 11.4], [12, 11]];
    cr.newPath();
    points.forEach(point => cr.lineTo(...point));
    cr.closePath();
    cr.setSourceRGBA(0.08, 0.08, 0.12, 1);
    cr.fillPreserve();
    cr.setSourceRGBA(...WHITE, 1);
    cr.setLineWidth(1.3);
    cr.stroke();
    cr.restore();
}

/** The highlight line, stronger than the real one to be seen at this size. */
export function drawHighlight(cr, box, light, reach) {
    edgePath(cr, ...box, 2);
    cr.setSourceRGBA(...WHITE, 0.2);
    cr.strokePreserve();
    strokeRimLight(cr, WHITE, light, reach, 0.9);
}

/**
 * @param {Function} draw - gets the widget, the context and the time from 0 to 1
 * @param {string} description - for screen readers
 * @param {object} options
 * @param {number} options.stillTime - shown to those who don't want movement
 */
export function createPicture(draw, description, {
    stillTime, seconds = LOOP_SECONDS, width = WIDTH, height = HEIGHT, scale = SCALE,
}) {
    const area = new Gtk.DrawingArea({
        content_width: width * scale,
        content_height: height * scale,
        halign: Gtk.Align.CENTER,
        accessible_role: Gtk.AccessibleRole.IMG,
    });
    area.update_property([Gtk.AccessibleProperty.LABEL], [description]);
    let tickId = 0;
    let start = 0;
    let time = stillTime;
    area.set_draw_func((_area, cr) => {
        cr.scale(scale, scale);
        draw(area, cr, time);
        cr.$dispose();
    });
    // From the beginning
    area.play = () => {
        start = 0;
        tickId ||= area.add_tick_callback((_widget, clock) => {
            const now = clock.get_frame_time() / 1000000;
            start ||= now;
            const newTime = Gtk.Settings.get_default().gtk_enable_animations
                ? (now - start) / seconds % 1 : stillTime;
            if (newTime !== time) {
                time = newTime;
                area.queue_draw();
            }
            return true;
        });
    };
    area.stop = () => {
        if (tickId)
            area.remove_tick_callback(tickId);
        tickId = 0;
    };
    return area;
}

/** Picture for the card of a design. */
export const createCardPicture = (draw, description) => createPicture(draw, description, {
    stillTime: 0.25, seconds: 5, width: CARD_WIDTH, height: CARD_HEIGHT, scale: 1,
});
