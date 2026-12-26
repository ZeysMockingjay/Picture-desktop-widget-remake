// Turns the grid of the editing mode on and off and sets the size of its cells.
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { clamp, contains } from './arrange.js';
import { getScaleFactor, scaled } from './scale.js';

// All sizes are in logical pixels.
const SIZES = [40, 60, 80, 120, 160];
const DEFAULT_STEP = 2;
const STEP_WIDTH = 26;
const KNOB_SIZE = 16;
const DOT_SIZE = 4;
const HEIGHT = 28;
const WIDTH = STEP_WIDTH * (SIZES.length - 1) + KNOB_SIZE;

export class GridControl {
    /**
     * @param {number} size - of the cells, or 0 for no grid
     * @param {Function} onChanged - called with the new size
     */
    constructor(size, onChanged) {
        this._size = size;
        this._onChanged = onChanged;
        this._step = size > 0 ? this._findStep(size) : DEFAULT_STEP;

        const content = new St.BoxLayout({ style: 'spacing: 6px;' });
        content.add_child(new St.Icon({
            icon_name: 'view-grid-symbolic',
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        content.add_child(new St.Label({
            text: _('Grid'),
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._toggle = new St.Button({ child: content, y_align: Clutter.ActorAlign.CENTER });
        this._toggle.connect('clicked', () =>
            this._setSize(this._size > 0 ? 0 : SIZES[this._step]));

        this._slider = new St.Widget({
            width: scaled(WIDTH),
            height: scaled(HEIGHT),
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: _('Grid size'),
        });
        const addPart = (x, width, height, alpha) => {
            const part = new St.Widget({
                x: scaled(x),
                y: scaled((HEIGHT - height) / 2),
                width: scaled(width),
                height: scaled(height),
                style: `background-color: rgba(255, 255, 255, ${alpha});` +
                    `border-radius: ${height / 2}px;`,
            });
            this._slider.add_child(part);
            return part;
        };
        addPart(KNOB_SIZE / 2, WIDTH - KNOB_SIZE, 2, 0.35);
        SIZES.forEach((_size, step) => addPart(
            STEP_WIDTH * step + (KNOB_SIZE - DOT_SIZE) / 2, DOT_SIZE, DOT_SIZE, 0.7
        ));
        this._knob = addPart(0, KNOB_SIZE, KNOB_SIZE, 1);

        this.actor = new St.BoxLayout({ style: 'spacing: 10px;' });
        this.actor.add_child(this._toggle);
        this.actor.add_child(this._slider);
        this._update();
    }

    /** Whether a position on the screen is on the slider. */
    isOnSlider(x, y) {
        const [left, top] = this._slider.get_transformed_position();
        const { width, height } = this._slider;
        return contains({ x: left, y: top, width, height }, x, y);
    }

    /** Move the slider to the step closest to a position on the screen. */
    slideTo(x) {
        const [left] = this._slider.get_transformed_position();
        const position = (x - left) / getScaleFactor() - KNOB_SIZE / 2;
        this._step = clamp(Math.round(position / STEP_WIDTH), 0, SIZES.length - 1);
        this._setSize(SIZES[this._step]);
    }

    _findStep(size) {
        const distances = SIZES.map(value => Math.abs(value - size));
        return distances.indexOf(Math.min(...distances));
    }

    _setSize(size) {
        if (size === this._size)
            return;
        this._size = size;
        this._update();
        this._onChanged(size);
    }

    _update() {
        const isOn = this._size > 0;
        this._toggle.style = 'border-radius: 99px; padding: 5px 12px; color: white;' +
            `background-color: rgba(255, 255, 255, ${isOn ? 0.22 : 0});`;
        this._slider.opacity = isOn ? 255 : 110;
        this._knob.x = scaled(STEP_WIDTH * this._step);
    }
}
