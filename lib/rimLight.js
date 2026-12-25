import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {
    easeTowards, radialGradient, RIM_WIDTH, roundedRectangle, strokeRimLight, WHITE,
} from './drawing.js';

// Reach of the light, relative to the frame's diagonal.
const LIGHT_REACH = 0.65;
const RIM_STRENGTH = 0.62;
// A large, faint circle of light on the picture itself.
const GLOW_REACH = 0.5;
const GLOW_STRENGTH = 0.11;
// Drawn this much smaller and enlarged by the graphics card, which is far faster.
const GLOW_SCALE = 6;

/** Whether to avoid movement; always false before St.ReducedMotion existed. */
export function prefersReducedMotion() {
    const reduce = St.ReducedMotion?.REDUCE;
    return reduce !== undefined && St.Settings.get().reducedMotion === reduce;
}

/**
 * Light on a desktop frame that follows the pointer: a thin line on its edge and
 * a soft glow on the picture. Add `actor` on top of the frame and
 * call setPointer() with stage coordinates.
 */
export class RimLight {
    constructor() {
        this._cornerRadius = 0;
        // Light position relative to the frame; null until first known.
        this._position = null;
        this._target = null;

        this.actor = new St.Widget({ reactive: false });
        this._glow = new St.DrawingArea({
            reactive: false,
            scale_x: GLOW_SCALE,
            scale_y: GLOW_SCALE,
        });
        this._glow.connect('repaint', () => this._drawGlow());
        this.actor.add_child(this._glow);
        this._rim = new St.DrawingArea({ reactive: false });
        this._rim.connect('repaint', () => this._drawRim());
        this.actor.add_child(this._rim);

        // Runs only while the light is catching up with the pointer.
        this._timeline = Clutter.Timeline.new_for_actor(this.actor, 1000);
        this._timeline.set_repeat_count(-1);
        this._timeline.connect('new-frame', () => {
            this._advance(this._timeline.get_delta() / 1000);
        });
        this.actor.connect('destroy', () => this._timeline.stop());
    }

    setGeometry(width, height, cornerRadius) {
        this._cornerRadius = cornerRadius;
        this.actor.set_position(0, 0);
        this.actor.set_size(width, height);
        this._rim.set_size(width, height);
        this._glow.set_size(width / GLOW_SCALE, height / GLOW_SCALE);
        this._repaint();
    }

    setPointer(stageX, stageY) {
        if (!this.actor.mapped)
            return;
        const [ok, x, y] = this.actor.transform_stage_point(stageX, stageY);
        if (!ok || !Number.isFinite(x) || !Number.isFinite(y))
            return;
        if (this._target?.x === x && this._target?.y === y)
            return;

        this._target = { x, y };
        const wasLit = this._position && this._reaches(this._position);
        if (!wasLit && !this._reaches(this._target)) {
            // Too far away to be visible before or after: nothing to redraw.
            this._timeline.stop();
            this._position = this._target;
        } else if (!this._position || prefersReducedMotion()) {
            this._timeline.stop();
            this._position = this._target;
            this._repaint();
        } else if (!this._timeline.is_playing()) {
            this._timeline.start();
        }
    }

    _advance(elapsedSeconds) {
        this._position = easeTowards(this._position, this._target, elapsedSeconds);
        if (this._position === this._target)
            this._timeline.stop();
        this._repaint();
    }

    _repaint() {
        this._rim.queue_repaint();
        this._glow.queue_repaint();
    }

    _getReach() {
        return Math.hypot(this.actor.width, this.actor.height) * LIGHT_REACH;
    }

    _reaches({ x, y }) {
        const dx = Math.max(-x, 0, x - this.actor.width);
        const dy = Math.max(-y, 0, y - this.actor.height);
        return Math.hypot(dx, dy) < this._getReach();
    }

    _drawGlow() {
        const cr = this._glow.get_context();
        if (this._position) {
            const { width, height } = this.actor;
            cr.scale(1 / GLOW_SCALE, 1 / GLOW_SCALE);
            // Enlarging blurs the edge, so stay a little inside.
            const inset = GLOW_SCALE / 2;
            roundedRectangle(
                cr, inset, inset, width - 2 * inset, height - 2 * inset,
                this._cornerRadius - inset
            );
            const { x, y } = this._position;
            // Fades out slowly, so that no edge is visible.
            cr.setSource(radialGradient(x, y, Math.hypot(width, height) * GLOW_REACH, [
                [0, ...WHITE, GLOW_STRENGTH],
                [0.3, ...WHITE, GLOW_STRENGTH * 0.7],
                [0.65, ...WHITE, GLOW_STRENGTH * 0.2],
                [1, ...WHITE, 0],
            ]));
            cr.fill();
        }
        cr.$dispose();
    }

    _drawRim() {
        const cr = this._rim.get_context();
        try {
            const [width, height] = this._rim.get_surface_size();
            if (!this._position || width <= RIM_WIDTH || height <= RIM_WIDTH)
                return;

            // Inset by half the line so the outer edge meets the frame's edge.
            const inset = RIM_WIDTH / 2;
            roundedRectangle(
                cr, inset, inset,
                width - RIM_WIDTH, height - RIM_WIDTH,
                this._cornerRadius - inset
            );
            cr.setLineWidth(RIM_WIDTH);
            strokeRimLight(
                cr, WHITE, this._position, this._getReach(), RIM_STRENGTH
            );
        } finally {
            cr.$dispose();
        }
    }
}
