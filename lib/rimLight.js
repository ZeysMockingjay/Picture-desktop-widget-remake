import Clutter from 'gi://Clutter';
import St from 'gi://St';

import { easeTowards } from './drawing.js';
import { drawEdgeLight, drawGlow, getLightReach } from './highlight.js';

// The glow is drawn smaller and enlarged by the graphics card, which is far faster.
// It is soft enough for that.
const GLOW_SIZE = 130;
const MIN_GLOW_SCALE = 6;
const MAX_GLOW_SCALE = 16;

/** Whether to avoid movement; always false before St.ReducedMotion existed. */
export function prefersReducedMotion() {
    const reduce = St.ReducedMotion?.REDUCE;
    return reduce !== undefined && St.Settings.get().reducedMotion === reduce;
}

/**
 * Light on a desktop frame that follows the pointer: the line on its edge gets
 * brighter, and a soft glow can be on the picture. Add `actor` on top of the frame and
 * call setPointer() with stage coordinates.
 */
export class RimLight {
    constructor() {
        this._cornerRadius = 0;
        this._highlight = null;
        this._glowScale = 1;
        // Light position relative to the frame; null while it is off.
        this._position = null;
        this._target = null;

        this.actor = new St.Widget({ reactive: false });
        this._glow = this._createArea(cr => this._drawGlow(cr));
        this._rim = this._createArea(cr => this._drawRim(cr));

        // Runs only while the light is catching up with the pointer.
        this._timeline = Clutter.Timeline.new_for_actor(this.actor, 1000);
        this._timeline.set_repeat_count(-1);
        this._timeline.connect('new-frame', () => {
            this._advance(this._timeline.get_delta() / 1000);
        });
        // It needs the actor to be on the screen, also while frames change layers.
        this.actor.connect('notify::mapped', () => {
            if (!this.actor.mapped)
                this._timeline.stop();
            else if (this._position !== this._target)
                this._timeline.start();
        });
        this.actor.connect('destroy', () => this._timeline.stop());
    }

    setGeometry(width, height, cornerRadius) {
        this._cornerRadius = cornerRadius;
        this._glowScale = Math.max(MIN_GLOW_SCALE, Math.min(
            MAX_GLOW_SCALE, Math.max(width, height) / GLOW_SIZE
        ));
        this.actor.set_size(width, height);
        this._rim.set_size(width, height);
        this._glow.set_size(width / this._glowScale, height / this._glowScale);
        this._glow.set_scale(this._glowScale, this._glowScale);
        this._repaint();
    }

    /** See highlight.js; its line width is in desktop pixels here. */
    setHighlight(highlight) {
        this._highlight = highlight;
        this._glow.visible = highlight.glow;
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

    /** Stay dark until the next call of setPointer(). */
    turnOff() {
        if (!this._position)
            return;
        this._timeline.stop();
        this._position = null;
        this._target = null;
        this._repaint();
    }

    _advance(elapsedSeconds) {
        this._position = easeTowards(this._position, this._target, elapsedSeconds);
        if (this._position === this._target)
            this._timeline.stop();
        this._repaint();
    }

    _reaches({ x, y }) {
        const { width, height } = this.actor;
        const dx = Math.max(-x, 0, x - width);
        const dy = Math.max(-y, 0, y - height);
        return Math.hypot(dx, dy) < getLightReach(width, height, this._highlight);
    }

    // Drawing -----------------------------------------------------------------

    _createArea(draw) {
        const area = new St.DrawingArea({ reactive: false });
        area.connect('repaint', () => {
            const cr = area.get_context();
            if (this._position)
                draw(cr);
            cr.$dispose();
        });
        this.actor.add_child(area);
        return area;
    }

    _repaint() {
        this._glow.queue_repaint();
        this._rim.queue_repaint();
    }

    _drawGlow(cr) {
        const { width, height } = this.actor;
        cr.scale(1 / this._glowScale, 1 / this._glowScale);
        // Enlarging blurs the edge, so stay a little inside.
        const inset = this._glowScale / 2;
        drawGlow(cr, this._position, {
            x: inset,
            y: inset,
            width: width - 2 * inset,
            height: height - 2 * inset,
            radius: this._cornerRadius - inset,
        }, this._highlight);
    }

    _drawRim(cr) {
        const { width, height } = this.actor;
        drawEdgeLight(
            cr, this._position,
            { x: 0, y: 0, width, height, radius: this._cornerRadius }, this._highlight
        );
    }
}
