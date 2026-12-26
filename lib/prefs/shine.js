// Light that fans out from behind an icon when the pointer gets close: streaks in
// three layers that turn against each other.
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk';

import { radialGradient } from '../drawing.js';

// How far away the pointer is when the light begins, and when it is at its strongest.
const FAR = 34;
const NEAR = 4;
// How far the light goes from the middle of the icon.
const REACH = 25;
// It gets stronger and weaker with a delay.
const SMOOTHING_SECONDS = 0.13;
// How wide and how strong the parts of a streak are; together, its sides look soft.
const SOFTNESS = [[1, 0.3], [0.62, 0.35], [0.28, 0.5]];

// `speed` is in turns per minute, `width` in radians, and `length` a share of the reach.
const LAYERS = [
    { count: 7, speed: 5, width: 0.42, length: 0.9, opacity: 0.62, color: [0.93, 0.04, 0.2] },
    { count: 9, speed: -8, width: 0.2, length: 1, opacity: 0.85, color: [1, 0.3, 0.38] },
    { count: 6, speed: 12, width: 0.13, length: 0.92, opacity: 1, color: [1, 0.86, 0.86] },
];

// Always the same, but without a pattern: 0 to 1.
const scatter = (layer, i) => ((layer * 7 + i + 1) * 0.6180339) % 1;

function drawStreak(cr, angle, width, length, color, opacity) {
    cr.setSource(radialGradient(0, 0, length, [
        [0, ...color, opacity], [0.45, ...color, opacity * 0.7], [1, ...color, 0],
    ]));
    cr.moveTo(0, 0);
    cr.arc(0, 0, length, angle - width / 2, angle + width / 2);
    cr.closePath();
    cr.fill();
}

// Around 0, 0. `strength` is 0 to 1.
export function drawShine(cr, seconds, strength) {
    const reach = REACH * (0.6 + 0.4 * strength);
    cr.setSource(radialGradient(0, 0, reach * 0.8, [
        [0, 1, 0.1, 0.26, 0.36 * strength], [1, 1, 0.05, 0.2, 0],
    ]));
    cr.arc(0, 0, reach * 0.8, 0, 2 * Math.PI);
    cr.fill();
    LAYERS.forEach(({ count, speed, width, length, opacity, color }, layer) => {
        const turn = seconds * speed / 60 * 2 * Math.PI;
        for (let i = 0; i < count; i++) {
            const chance = scatter(layer, i);
            // Each one glimmers at its own pace.
            const glimmer = 0.78 + 0.22 * Math.sin(seconds * (1.6 + 2 * chance) + 40 * chance);
            const angle = turn + (i + 0.7 * chance) / count * 2 * Math.PI;
            for (const [share, part] of SOFTNESS) {
                drawStreak(cr, angle, width * share * (0.7 + 0.6 * chance),
                    reach * length * (0.72 + 0.28 * scatter(layer + 3, i)) * glimmer,
                    color, opacity * part * strength * glimmer);
            }
        }
    });
}

/** Area for an icon, with room for the light behind it and around it. */
export const ShineArea = GObject.registerClass(
class ShineArea extends Gtk.DrawingArea {
    _init(params) {
        super._init(params);
        this._strength = 0;
        this._target = 0;
        this._seconds = 0;
        this._tickId = 0;
    }

    /** Distance between the pointer and the middle of the icon in pixels. */
    setDistance(distance) {
        const closeness = Math.min(1, Math.max(0, (FAR - distance) / (FAR - NEAR)));
        this._target = closeness ** 1.4;
        if (this._target > 0 && !this._tickId)
            this._start();
    }

    _start() {
        let last = 0;
        this._tickId = this.add_tick_callback((_widget, clock) => {
            const now = clock.get_frame_time() / 1000000;
            const elapsed = last ? Math.min(0.05, now - last) : 0;
            last = now;
            // For those who don't want movement, the light is there but stands still.
            if (Gtk.Settings.get_default().gtk_enable_animations)
                this._seconds += elapsed;
            this._strength += (this._target - this._strength) *
                (1 - Math.exp(-elapsed / SMOOTHING_SECONDS));
            const isOver = this._target === 0 && this._strength < 0.01;
            if (isOver) {
                this._strength = 0;
                this._tickId = 0;
            }
            this.queue_draw();
            return !isOver;
        });
    }

    vfunc_snapshot(snapshot) {
        if (this._strength > 0) {
            const width = this.get_width();
            const height = this.get_height();
            const area = new Graphene.Rect();
            area.init(width / 2 - REACH, height / 2 - REACH, 2 * REACH, 2 * REACH);
            const cr = snapshot.append_cairo(area);
            cr.translate(width / 2, height / 2);
            drawShine(cr, this._seconds, this._strength);
            cr.$dispose();
        }
        super.vfunc_snapshot(snapshot);
    }
});
