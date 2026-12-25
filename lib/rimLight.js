import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {
    easeTowards, RIM_WIDTH, roundedRectangle, strokeRimLight, WHITE,
} from './drawing.js';

// Reach of the light, relative to the frame's diagonal.
const LIGHT_REACH = 0.65;
/** Whether to avoid movement; always false before St.ReducedMotion existed. */
export function prefersReducedMotion() {
    const reduce = St.ReducedMotion?.REDUCE;
    return reduce !== undefined && St.Settings.get().reducedMotion === reduce;
}

/**
 * Outline for a desktop frame with a light that follows the pointer, matching
 * the frame thumbnails in the preferences. Add `actor` on top of the frame and
 * call setPointer() with stage coordinates.
 */
export class RimLight {
    constructor() {
        this._cornerRadius = 0;
        // Light position relative to the frame; null until first known.
        this._position = null;
        this._target = null;

        this.actor = new St.DrawingArea({ reactive: false });
        this.actor.connect('repaint', () => this._draw());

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
        this.actor.queue_repaint();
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
            this.actor.queue_repaint();
        } else if (!this._timeline.is_playing()) {
            this._timeline.start();
        }
    }

    _advance(elapsedSeconds) {
        this._position = easeTowards(this._position, this._target, elapsedSeconds);
        if (this._position === this._target)
            this._timeline.stop();
        this.actor.queue_repaint();
    }

    _getReach() {
        return Math.hypot(this.actor.width, this.actor.height) * LIGHT_REACH;
    }

    _reaches({ x, y }) {
        const dx = Math.max(-x, 0, x - this.actor.width);
        const dy = Math.max(-y, 0, y - this.actor.height);
        return Math.hypot(dx, dy) < this._getReach();
    }

    _draw() {
        const cr = this.actor.get_context();
        try {
            const [width, height] = this.actor.get_surface_size();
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
            strokeRimLight(cr, WHITE, this._position, this._getReach());
        } finally {
            cr.$dispose();
        }
    }
}
