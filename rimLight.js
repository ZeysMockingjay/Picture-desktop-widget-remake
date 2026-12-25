import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Cairo from 'cairo';

const LINE_WIDTH = 3;
const BASE_OPACITY = 0.24;
// Reach of the light, relative to the frame's diagonal.
const LIGHT_REACH = 0.65;
const SMOOTHING_SECONDS = 0.09;
// GNOME's default blue, for shells without accent colors (GNOME 46).
const FALLBACK_COLOR = { red: 0x35, green: 0x84, blue: 0xe4 };

function getAccentColor() {
    const context = St.ThemeContext.get_for_stage(global.stage);
    const color = context.get_accent_color?.()[0] ?? FALLBACK_COLOR;
    return [color.red / 255, color.green / 255, color.blue / 255];
}

function appendRoundedRectanglePath(cr, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    cr.newPath();
    cr.arc(x + width - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + width - r, y + height - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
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

    setPointer(stageX, stageY, smooth) {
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
        } else if (!smooth || !this._position) {
            this._timeline.stop();
            this._position = this._target;
            this.actor.queue_repaint();
        } else if (!this._timeline.is_playing()) {
            this._timeline.start();
        }
    }

    _advance(elapsedSeconds) {
        const { x, y } = this._position;
        const dx = this._target.x - x;
        const dy = this._target.y - y;
        if (Math.hypot(dx, dy) < 0.1) {
            this._position = this._target;
            this._timeline.stop();
        } else {
            const progress = 1 - Math.exp(-elapsedSeconds / SMOOTHING_SECONDS);
            this._position = { x: x + dx * progress, y: y + dy * progress };
        }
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
            if (width <= LINE_WIDTH || height <= LINE_WIDTH)
                return;

            const [red, green, blue] = getAccentColor();
            // Inset by half the line so the outer edge meets the frame's edge.
            const inset = LINE_WIDTH / 2;
            appendRoundedRectanglePath(
                cr, inset, inset,
                width - LINE_WIDTH, height - LINE_WIDTH,
                this._cornerRadius - inset
            );
            cr.setLineWidth(LINE_WIDTH);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setSourceRGBA(red, green, blue, BASE_OPACITY);
            cr.strokePreserve();

            if (this._position) {
                const { x, y } = this._position;
                const light = new Cairo.RadialGradient(
                    x, y, 0, x, y, this._getReach()
                );
                light.addColorStopRGBA(0, red, green, blue, 0.85);
                light.addColorStopRGBA(0.35, red, green, blue, 0.48);
                light.addColorStopRGBA(1, red, green, blue, 0);
                cr.setSource(light);
                cr.stroke();
            }
        } finally {
            cr.$dispose();
        }
    }
}
