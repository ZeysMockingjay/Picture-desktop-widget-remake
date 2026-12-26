// Small icons with a light that follows the pointer.
import Cairo from 'cairo';
import Gtk from 'gi://Gtk';

import { easeTowards, radialGradient, roundedRectangle } from '../drawing.js';
import { isOnDark, ShineArea } from './shine.js';

const ICON_SIZE = 20;
const CENTER = ICON_SIZE / 2;
const HEART_SIZE = ICON_SIZE * 0.68;
const BUG_SIZE = ICON_SIZE * 0.74;
const INFO_SIZE = ICON_SIZE * 0.74;

// Made for dark buttons; on light ones, everything that is not red is inverted.
const createGray = isDark => (offset, value) => {
    const shade = isDark ? value : 1 - value;
    return [offset, shade, shade, shade, 1];
};

// `draw` gets the position of the light.
export function createGlowArea(size, draw, Area = Gtk.DrawingArea) {
    const area = new Area({
        content_width: size,
        content_height: size,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    });
    const center = size / 2;
    let light = { x: center, y: center };
    let target = light;
    let tickId = 0;
    let lastFrameTime = 0;

    area.set_draw_func((_area, cr) => {
        draw(cr, light, isOnDark(area));
        cr.$dispose();
    });

    /** Move the light; -1 to 1 on each axis, where 0 is the middle. */
    area.setLight = (x, y) => {
        // Unknown until the window has a size, and would spoil every later step.
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return;
        // Farther away, keep the direction and stay on the edge.
        const scale = center / Math.max(1, Math.abs(x), Math.abs(y));
        target = { x: center + x * scale, y: center + y * scale };
        if (tickId || (target.x === light.x && target.y === light.y))
            return;
        lastFrameTime = 0;
        tickId = area.add_tick_callback((_widget, clock) => {
            const time = clock.get_frame_time();
            const elapsed = lastFrameTime ? (time - lastFrameTime) / 1000000 : 0;
            lastFrameTime = time;
            light = easeTowards(light, target, Math.min(elapsed, 0.05));
            area.queue_draw();
            if (light !== target)
                return true;
            tickId = 0;
            return false;
        });
    };
    return area;
}

// The inside of an icon has a second light, which moves less.
function createGlowIcon(drawingSize, draw, Area) {
    return createGlowArea(ICON_SIZE, (cr, light, isDark) => {
        const dx = light.x - CENTER;
        const dy = light.y - CENTER;
        const distance = Math.hypot(dx, dy) || 1;
        const shift = drawingSize * 0.38 *
            Math.min(1, Math.max(Math.abs(dx), Math.abs(dy)) / CENTER);
        draw(cr, light, {
            x: CENTER + dx / distance * shift,
            y: CENTER + dy / distance * shift,
        }, isDark);
    }, Area);
}

function heartPath(cr) {
    const size = HEART_SIZE;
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
    return createGlowIcon(HEART_SIZE, (cr, light, inner) => {
        heartPath(cr);
        cr.setLineWidth(HEART_SIZE * 0.16);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setSource(radialGradient(light.x, light.y, HEART_SIZE * 1.2, [
            [0.15, 1, 0.1, 0.42, 1],
            [0.45, 0.96, 0.02, 0.28, 1],
            [0.75, 0.65, 0, 0.19, 1],
            [1, 0.25, 0, 0.07, 1],
        ]));
        cr.strokePreserve();
        cr.setSource(radialGradient(inner.x, inner.y, HEART_SIZE, [
            [0, 0.76, 0.015, 0.23, 1],
            [0.45, 0.68, 0.006, 0.19, 1],
            [1, 0.48, 0, 0.13, 1],
        ]));
        cr.fill();
    }, ShineArea);
}

function bugBodyPath(cr) {
    const size = BUG_SIZE;
    const width = size * 0.36;
    roundedRectangle(
        cr, CENTER - width / 2, CENTER - size * 0.22,
        width, size * 0.48, width / 2
    );
    cr.newSubPath();
    cr.arc(CENTER, CENTER - size * 0.32, size * 0.13, 0, Math.PI * 2);
}

function bugPath(cr) {
    const size = BUG_SIZE;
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
    return createGlowIcon(BUG_SIZE, (cr, light, inner, isDark) => {
        const gray = createGray(isDark);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        bugPath(cr);
        cr.setLineWidth(BUG_SIZE * 0.11);
        cr.setSource(radialGradient(light.x, light.y, BUG_SIZE * 0.84, [
            gray(0.15, 1), gray(0.5, 0.8), gray(1, 0.38),
        ]));
        cr.stroke();
        bugBodyPath(cr);
        cr.setSource(radialGradient(inner.x, inner.y, BUG_SIZE, [
            gray(0, 0.768), gray(0.45, 0.672), gray(1, 0.015),
        ]));
        cr.fill();
        bugPath(cr);
        cr.setLineWidth(BUG_SIZE * 0.055);
        cr.setSourceRGBA(...gray(0, 1).slice(1, 4), 0.9);
        cr.stroke();
    });
}

export function createInfoIcon() {
    return createGlowIcon(INFO_SIZE, (cr, light, _inner, isDark) => {
        const gray = createGray(isDark);
        const size = INFO_SIZE;
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setSource(radialGradient(light.x, light.y, size * 1.1, [
            gray(0.15, 1), gray(0.5, 0.85), gray(1, 0.45),
        ]));
        cr.setLineWidth(size * 0.11);
        cr.arc(CENTER, CENTER, size * 0.46, 0, Math.PI * 2);
        cr.stroke();
        cr.setLineWidth(size * 0.13);
        cr.moveTo(CENTER, CENTER - size * 0.01);
        cr.lineTo(CENTER, CENTER + size * 0.21);
        cr.stroke();
        cr.arc(CENTER, CENTER - size * 0.2, size * 0.085, 0, Math.PI * 2);
        cr.fill();
    });
}
