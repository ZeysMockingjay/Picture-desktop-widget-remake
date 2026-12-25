// Small icons with a light that follows the pointer.
import Cairo from 'cairo';
import Gtk from 'gi://Gtk';

import { easeTowards, radialGradient, roundedRectangle } from '../drawing.js';

const ICON_SIZE = 20;
const CENTER = ICON_SIZE / 2;
const DRAWING_SIZE = ICON_SIZE * 0.84;

const gray = (offset, value) => [offset, value, value, value, 1];

// `draw` gets the light position and a second, weaker one for the inside.
function createGlowIcon(draw) {
    const icon = new Gtk.DrawingArea({
        content_width: ICON_SIZE,
        content_height: ICON_SIZE,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });
    let light = { x: CENTER, y: CENTER };
    let target = light;
    let tickId = 0;
    let lastFrameTime = 0;

    icon.set_draw_func((_area, cr) => {
        const dx = light.x - CENTER;
        const dy = light.y - CENTER;
        const distance = Math.hypot(dx, dy) || 1;
        const shift = DRAWING_SIZE * 0.38 *
            Math.min(1, Math.max(Math.abs(dx), Math.abs(dy)) / CENTER);
        draw(cr, light, {
            x: CENTER + dx / distance * shift,
            y: CENTER + dy / distance * shift,
        });
        cr.$dispose();
    });

    /** Move the light; -1 to 1 on each axis, where 0 is the middle. */
    icon.setLight = (x, y) => {
        // Farther away, keep the direction and stay on the icon's edge.
        const scale = CENTER / Math.max(1, Math.abs(x), Math.abs(y));
        target = { x: CENTER + x * scale, y: CENTER + y * scale };
        if (target.x === light.x && target.y === light.y)
            return;
        if (tickId)
            return;
        lastFrameTime = 0;
        tickId = icon.add_tick_callback((_widget, clock) => {
            const time = clock.get_frame_time();
            const elapsed = lastFrameTime ? (time - lastFrameTime) / 1000000 : 0;
            lastFrameTime = time;
            light = easeTowards(light, target, Math.min(elapsed, 0.05));
            icon.queue_draw();
            if (light !== target)
                return true;
            tickId = 0;
            return false;
        });
    };
    return icon;
}

function heartPath(cr) {
    const size = DRAWING_SIZE;
    const radius = size / 4;
    const left = CENTER - radius;
    const right = CENTER + radius;
    const lobeY = CENTER - size / 4;
    const tipY = CENTER + size * 0.38;
    // Angle at which the line from the tip touches the left lobe.
    const toTip = Math.atan2(tipY - lobeY, radius);
    const touch = toTip + Math.acos(radius / Math.hypot(radius, tipY - lobeY));

    cr.newPath();
    cr.moveTo(CENTER, lobeY);
    cr.arcNegative(left, lobeY, radius, 0, touch - 2 * Math.PI);
    cr.lineTo(CENTER, tipY);
    cr.arcNegative(right, lobeY, radius, Math.PI - touch, -Math.PI);
    cr.closePath();
}

export function createHeartIcon() {
    return createGlowIcon((cr, light, inner) => {
        heartPath(cr);
        cr.setLineWidth(DRAWING_SIZE * 0.16);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setSource(radialGradient(light.x, light.y, DRAWING_SIZE * 1.2, [
            [0.15, 1, 0.1, 0.42, 1],
            [0.45, 0.96, 0.02, 0.28, 1],
            [0.75, 0.65, 0, 0.19, 1],
            [1, 0.25, 0, 0.07, 1],
        ]));
        cr.strokePreserve();
        cr.setSource(radialGradient(inner.x, inner.y, DRAWING_SIZE, [
            [0, 0.76, 0.015, 0.23, 1],
            [0.45, 0.68, 0.006, 0.19, 1],
            [1, 0.48, 0, 0.13, 1],
        ]));
        cr.fill();
    });
}

function bugBodyPath(cr) {
    const size = DRAWING_SIZE;
    const width = size * 0.36;
    roundedRectangle(
        cr, CENTER - width / 2, CENTER - size * 0.22,
        width, size * 0.48, width / 2
    );
    cr.newSubPath();
    cr.arc(CENTER, CENTER - size * 0.32, size * 0.13, 0, Math.PI * 2);
}

function bugPath(cr) {
    const size = DRAWING_SIZE;
    bugBodyPath(cr);
    for (const side of [-1, 1]) {
        cr.moveTo(CENTER + side * size * 0.07, CENTER - size * 0.41);
        cr.lineTo(CENTER + side * size * 0.2, CENTER - size * 0.5);
        for (const offset of [-0.15, 0, 0.15]) {
            const y = CENTER + size * offset;
            cr.moveTo(CENTER + side * size * 0.16, y);
            cr.lineTo(CENTER + side * size * 0.31, y);
            cr.lineTo(
                CENTER + side * size * 0.4,
                y + Math.sign(offset || side) * size * 0.1
            );
        }
    }
}

export function createBugIcon() {
    return createGlowIcon((cr, light, inner) => {
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        bugPath(cr);
        cr.setLineWidth(DRAWING_SIZE * 0.11);
        cr.setSource(radialGradient(light.x, light.y, DRAWING_SIZE * 0.84, [
            gray(0.15, 1), gray(0.5, 0.8), gray(1, 0.38),
        ]));
        cr.stroke();
        bugBodyPath(cr);
        cr.setSource(radialGradient(inner.x, inner.y, DRAWING_SIZE, [
            gray(0, 0.768), gray(0.45, 0.672), gray(1, 0.015),
        ]));
        cr.fill();
        bugPath(cr);
        cr.setLineWidth(DRAWING_SIZE * 0.055);
        cr.setSourceRGBA(1, 1, 1, 0.9);
        cr.stroke();
    });
}
