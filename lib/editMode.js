import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    contains, createGrid, findArea, keepInside, resizeRectangle,
    snapToGrid, snapToOthers, toProfile,
} from './arrange.js';
import { GridControl } from './gridControl.js';
import { scaled } from './scale.js';

const FADE_MS = 200;
// Sizes in logical pixels.
const DRAG_THRESHOLD = 4;
const SNAP_DISTANCE = 10;
const BAR_MARGIN = 20;
const DONE_MARGIN = 18;
// How far the grid fades out towards its edges, as part of its shorter side.
const GRID_FADE = 0.25;
const GRID_LINE_WIDTH = 1;
const HANDLE_SIZE = 14;
const HANDLE_REACH = 16;
const KEY_STEP = 5;
const LARGE_KEY_STEP = 50;

const HANDLES = [
    [-1, -1], [1, -1], [-1, 1], [1, 1], [-1, 0], [1, 0], [0, -1], [0, 1],
];

const ARROWS = {
    [Clutter.KEY_Left]: [-1, 0],
    [Clutter.KEY_Right]: [1, 0],
    [Clutter.KEY_Up]: [0, -1],
    [Clutter.KEY_Down]: [0, 1],
};

const DONE_COLOR = '#2ec27e';

function createDoneButton(padding, fontSize, onClicked) {
    const content = new St.BoxLayout({ style: 'spacing: 8px;' });
    content.add_child(new St.Icon({
        icon_name: 'object-select-symbolic',
        icon_size: fontSize + 2,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    content.add_child(new St.Label({
        text: _('Done'),
        y_align: Clutter.ActorAlign.CENTER,
    }));
    const button = new St.Button({
        child: content,
        style: `background-color: ${DONE_COLOR}; color: white; font-weight: bold;` +
            `font-size: ${fontSize}px; border-radius: 99px; padding: ${padding};` +
            'box-shadow: 0 2px 8px 0 rgba(0, 0, 0, 0.45);',
    });
    button.connect('clicked', onClicked);
    return button;
}

/**
 * Lets the user move and resize the frames on the desktop. Until it is
 * finished, a layer with the wallpaper and the frames covers all windows.
 */
export class EditMode {
    /**
     * @param {Frame[]} frames - from back to front
     * @param {object} options
     * @param {Frame} options.selected - the frame to start with
     * @param {Gio.Settings} options.settings - remembers the grid
     * @param {Function} options.onChanged - called with a frame and its new settings
     * @param {Function} options.onDone - the user wants to finish
     */
    constructor(frames, { selected, settings, onChanged, onDone }) {
        // From back to front, and in the order in which the Tab key selects them.
        this._frames = frames.filter(frame => frame.actor.visible);
        this._tabOrder = this._frames;
        this._settings = settings;
        this._onChanged = onChanged;
        this._onDone = onDone;
        this._isSliding = false;
        this._drag = null;

        this._layer = new St.Widget({
            reactive: true,
            can_focus: true,
            opacity: 0,
            width: global.stage.width,
            height: global.stage.height,
        });
        // Above the windows, but below the top bar and dock.
        Main.layoutManager.uiGroup.insert_child_above(this._layer, global.window_group);
        this._areas = Main.layoutManager.monitors.map(({ index }) => {
            const { x, y, width, height } =
                Main.layoutManager.getWorkAreaForMonitor(index);
            return { x, y, width, height };
        });
        this._addBackgrounds();
        for (const frame of this._frames) {
            this._home = frame.actor.get_parent();
            this._home.remove_child(frame.actor);
            this._layer.add_child(frame.actor);
            frame.setLifted(true);
        }
        this._addBar();
        this._addSelection();
        this._applyGrid();
        this._select(this._frames.includes(selected) ? selected : this._frames.at(-1));

        this._eventId = this._layer.connect('event', (_actor, event) => this._onEvent(event));
        this._grab = Main.pushModal(this._layer);
        this._layer.grab_key_focus();
        this._layer.ease({ opacity: 255, duration: FADE_MS });
        Main.layoutManager.connectObject('monitors-changed', () => onDone(), this);
    }

    /** Whether all input comes here. Up to GNOME 49, other programs can prevent that. */
    get hasInput() {
        return !this._grab.get_seat_state ||
            this._grab.get_seat_state() === Clutter.GrabState.ALL;
    }

    /** Put the frames back on the desktop. */
    destroy() {
        // Removing things below the pointer causes more events.
        this._layer.disconnect(this._eventId);
        this._endDrag();
        Main.layoutManager.disconnectObject(this);
        Main.popModal(this._grab);
        for (const frame of this._frames) {
            // Deleted in the meantime.
            if (frame.actor.get_parent() !== this._layer)
                continue;
            frame.setLifted(false);
            this._layer.remove_child(frame.actor);
            this._home.add_child(frame.actor);
        }
        this._backgrounds.forEach(background => background.destroy());
        this._layer.destroy();
    }

    _addBackgrounds() {
        const container = new Clutter.Actor();
        this._layer.add_child(container);
        this._backgrounds = Main.layoutManager.monitors.map(({ index }) =>
            new Background.BackgroundManager({ container, monitorIndex: index }));

        this._gridActor = new St.DrawingArea({
            width: this._layer.width,
            height: this._layer.height,
        });
        this._gridActor.connect('repaint', () => this._drawGrid());
        this._layer.add_child(this._gridActor);
    }

    // Grid --------------------------------------------------------------------

    _applyGrid() {
        const cellSize = scaled(this._settings.get_int('grid-size'));
        this._cellSize = cellSize;
        this._grids = cellSize > 0
            ? this._areas.map(area => createGrid(area, cellSize))
            : null;
        this._gridActor.visible = cellSize > 0;
        this._gridActor.queue_repaint();
    }

    _drawGrid() {
        const cr = this._gridActor.get_context();
        cr.setLineWidth(scaled(GRID_LINE_WIDTH));
        for (const { x: columns, y: rows } of this._grids ?? []) {
            this._drawLines(cr, columns, rows, false);
            this._drawLines(cr, rows, columns, true);
        }
        cr.$dispose();
    }

    // Parallel lines that fade out towards the edges of the grid.
    _drawLines(cr, positions, across, horizontal) {
        const [first, last] = [positions[0], positions.at(-1)];
        const [start, end] = [across[0], across.at(-1)];
        const fade = GRID_FADE * Math.min(last - first, end - start);
        const point = (along, position) => horizontal ? [along, position] : [position, along];
        const middle = scaled(GRID_LINE_WIDTH) / 2;
        for (const position of positions) {
            const strength = Math.min(1, (position - first) / fade, (last - position) / fade);
            if (strength <= 0)
                continue;
            // A dark and a light line, to be visible on every wallpaper.
            for (const [offset, value, alpha] of [[middle * 3, 0, 0.22], [middle, 1, 0.35]]) {
                const gradient = new Cairo.LinearGradient(...point(start, 0), ...point(end, 0));
                const edge = fade / (end - start);
                for (const [stop, opacity] of [[0, 0], [edge, 1], [1 - edge, 1], [1, 0]]) {
                    gradient.addColorStopRGBA(
                        stop, value, value, value, alpha * strength * opacity
                    );
                }
                cr.setSource(gradient);
                cr.moveTo(...point(start, position + offset));
                cr.lineTo(...point(end, position + offset));
                cr.stroke();
            }
        }
    }

    // Selection ---------------------------------------------------------------

    _addSelection() {
        this._outline = new St.Widget({ style: 'border: 2px solid white;' });
        this._layer.add_child(this._outline);
        this._handleSize = scaled(HANDLE_SIZE);
        this._handles = HANDLES.map(([directionX, directionY]) => {
            const actor = new St.Widget({
                width: this._handleSize,
                height: this._handleSize,
                style: `background-color: white; border-radius: ${HANDLE_SIZE / 2}px;` +
                    'box-shadow: 0 1px 4px 0 rgba(0, 0, 0, 0.6);',
            });
            this._layer.add_child(actor);
            return { actor, directionX, directionY };
        });
        // Right at the frame, where the user is looking.
        this._frameDone = createDoneButton('10px 26px', 17, () => this._onDone());
        this._layer.add_child(this._frameDone);
    }

    _select(frame) {
        this._selected = frame ?? null;
        if (frame) {
            // In front of the others.
            this._frames = [...this._frames.filter(other => other !== frame), frame];
            this._layer.set_child_below_sibling(frame.actor, this._outline);
        }
        this._updateSelection();
    }

    _updateSelection() {
        const frame = this._selected;
        this._outline.visible = !!frame;
        this._frameDone.visible = !!frame;
        this._handles.forEach(({ actor }) => {
            actor.visible = !!frame;
        });
        if (!frame)
            return;
        const { x, y, width, height } = frame.rectangle;
        this._outline.set_position(x, y);
        this._outline.set_size(width, height);
        for (const { actor, directionX, directionY } of this._handles) {
            actor.set_position(
                Math.round(x + (width * (directionX + 1) - this._handleSize) / 2),
                Math.round(y + (height * (directionY + 1) - this._handleSize) / 2)
            );
        }
        // Don't move the buttons around while dragging.
        if (!this._drag) {
            this._placeBar(frame.rectangle);
            this._placeFrameDone();
        }
    }

    // Below the frame, or above or inside it where there is no room.
    _placeFrameDone() {
        const { rectangle } = this._selected;
        const { x, y, width, height } = rectangle;
        const area = this._areas[findArea(rectangle, this._areas)];
        const margin = scaled(DONE_MARGIN);
        const [, buttonWidth] = this._frameDone.get_preferred_width(-1);
        const [, buttonHeight] = this._frameDone.get_preferred_height(-1);
        const bar = this._bar;
        const [, barHeight] = bar.get_preferred_height(-1);
        const isFree = position => position >= area.y &&
            position + buttonHeight <= area.y + area.height &&
            (position >= bar.y + barHeight || position + buttonHeight <= bar.y);
        const places = [
            y + height + margin,
            y - margin - buttonHeight,
            y + height - margin - buttonHeight,
        ];
        const place = places.find(isFree) ?? places[2];
        this._frameDone.set_position(
            Math.round(Math.max(area.x, Math.min(
                area.x + area.width - buttonWidth, x + (width - buttonWidth) / 2
            ))),
            Math.round(place)
        );
    }

    _change(frame, rectangle) {
        frame.update({ ...frame.profile, ...toProfile(rectangle) });
        this._updateSelection();
    }

    _save(frame) {
        this._onChanged(frame, toProfile(frame.rectangle));
    }

    // Bar ---------------------------------------------------------------------

    _addBar() {
        const bar = new St.BoxLayout({
            style: 'background-color: rgba(30, 30, 34, 0.92); color: white;' +
                'border-radius: 99px; padding: 6px; spacing: 14px;' +
                'box-shadow: 0 2px 10px 0 rgba(0, 0, 0, 0.4);',
        });
        this._gridControl = new GridControl(this._settings.get_int('grid-size'), size => {
            this._settings.set_int('grid-size', size);
            this._applyGrid();
        });
        bar.add_child(this._gridControl.actor);
        bar.add_child(createDoneButton('5px 14px', 13, () => this._onDone()));
        this._layer.add_child(bar);
        this._bar = bar;

        this._placeBar();
    }

    // At the top, or at the bottom while the selected frame is there.
    _placeBar(frame = null) {
        const area = this._areas[Main.layoutManager.primaryIndex];
        const margin = scaled(BAR_MARGIN);
        const [, width] = this._bar.get_preferred_width(-1);
        const [, height] = this._bar.get_preferred_height(-1);
        const x = Math.round(area.x + (area.width - width) / 2);
        const top = Math.round(area.y + margin);
        const isInTheWay = frame &&
            frame.x < x + width && frame.x + frame.width > x &&
            frame.y < top + height + this._handleSize && frame.y + frame.height > area.y;
        this._bar.set_position(x, isInTheWay
            ? Math.round(area.y + area.height - height - margin)
            : top);
    }

    _isOnButtons(event) {
        return [this._bar, this._frameDone].some(({ visible, x, y, width, height }) =>
            visible && contains({ x, y, width, height }, ...event.get_coords()));
    }

    // Input -------------------------------------------------------------------

    _onEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS)
            return this._onKey(event);
        if (this._onSliderEvent(type, event))
            return Clutter.EVENT_STOP;
        // The buttons take care of themselves.
        if (!this._drag && this._isOnButtons(event))
            return Clutter.EVENT_PROPAGATE;

        const isButton = type === Clutter.EventType.BUTTON_PRESS ||
            type === Clutter.EventType.BUTTON_RELEASE;
        if (isButton && event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_STOP;

        switch (type) {
        case Clutter.EventType.BUTTON_PRESS:
        case Clutter.EventType.TOUCH_BEGIN:
            this._startDrag(...event.get_coords());
            return Clutter.EVENT_STOP;
        case Clutter.EventType.MOTION:
        case Clutter.EventType.TOUCH_UPDATE:
            this._moveDrag(...event.get_coords());
            return Clutter.EVENT_STOP;
        case Clutter.EventType.BUTTON_RELEASE:
        case Clutter.EventType.TOUCH_END:
        case Clutter.EventType.TOUCH_CANCEL:
            this._endDrag();
            return Clutter.EVENT_STOP;
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    // Following the slider here lets the pointer leave the bar while dragging.
    _onSliderEvent(type, event) {
        const { EventType } = Clutter;
        if (!this._isSliding) {
            if (this._drag || !this._gridControl.isOnSlider(...event.get_coords()) ||
                ![EventType.BUTTON_PRESS, EventType.TOUCH_BEGIN].includes(type))
                return false;
            this._isSliding = true;
        }
        const { BUTTON_PRESS, MOTION, TOUCH_BEGIN, TOUCH_UPDATE } = EventType;
        if ([EventType.BUTTON_RELEASE, EventType.TOUCH_END, EventType.TOUCH_CANCEL]
            .includes(type))
            this._isSliding = false;
        else if ([BUTTON_PRESS, MOTION, TOUCH_BEGIN, TOUCH_UPDATE].includes(type))
            this._gridControl.slideTo(event.get_coords()[0]);
        return true;
    }

    _findHandle(x, y) {
        if (!this._selected)
            return null;
        const { width, height } = this._selected.rectangle;
        // On small frames, leave room in the middle to move them.
        const reach = Math.min(scaled(HANDLE_REACH), width / 3, height / 3);
        const middle = this._handleSize / 2;
        return this._handles.find(({ actor }) =>
            Math.hypot(x - actor.x - middle, y - actor.y - middle) <= reach) ?? null;
    }

    _startDrag(x, y) {
        if (this._drag)
            return;
        const handle = this._findHandle(x, y);
        if (!handle) {
            const frame = this._frames.findLast(
                ({ rectangle }) => contains(rectangle, x, y)
            );
            this._select(frame);
            if (!frame)
                return;
        }
        this._drag = { x, y, handle, start: this._selected.rectangle, moved: false };
        // They may cover the place where the frame should go.
        this._bar.ease({ opacity: 60, duration: FADE_MS });
        this._frameDone.ease({ opacity: 0, duration: FADE_MS / 2 });
    }

    _moveDrag(x, y) {
        if (!this._drag)
            return;
        const { handle, start } = this._drag;
        const deltaX = x - this._drag.x;
        const deltaY = y - this._drag.y;
        // A click alone must not make a frame jump to the grid.
        if (!this._drag.moved && Math.hypot(deltaX, deltaY) < scaled(DRAG_THRESHOLD))
            return;
        this._drag.moved = true;
        this._change(this._selected, handle
            ? this._resize(start, handle.directionX, handle.directionY, deltaX, deltaY)
            : this._move({ ...start, x: start.x + deltaX, y: start.y + deltaY }));
    }

    _endDrag() {
        if (!this._drag)
            return;
        const { moved } = this._drag;
        this._drag = null;
        this._bar.ease({ opacity: 255, duration: FADE_MS });
        this._frameDone.ease({ opacity: 255, duration: FADE_MS });
        if (moved) {
            this._updateSelection();
            this._save(this._selected);
        }
    }

    _move(rectangle) {
        const index = findArea(rectangle, this._areas);
        if (this._grids)
            return snapToGrid(rectangle, this._grids[index], this._areas[index]);
        const others = this._frames
            .filter(frame => frame !== this._selected)
            .map(frame => frame.rectangle);
        return snapToOthers(
            rectangle, others, this._areas[index], scaled(SNAP_DISTANCE)
        );
    }

    _resize(rectangle, directionX, directionY, deltaX, deltaY) {
        const index = findArea(rectangle, this._areas);
        return resizeRectangle(
            rectangle, directionX, directionY, deltaX, deltaY,
            this._areas[index], this._grids?.[index]
        );
    }

    _selectNext(step) {
        const { length } = this._tabOrder;
        const index = this._selected
            ? this._tabOrder.indexOf(this._selected) + step
            : Math.min(0, step);
        this._select(this._tabOrder[(index + length) % length]);
    }

    _onKey(event) {
        const key = event.get_key_symbol();
        if ([Clutter.KEY_Escape, Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key)) {
            this._onDone();
            return Clutter.EVENT_STOP;
        }
        if (this._drag)
            return Clutter.EVENT_PROPAGATE;
        // Together with Shift, the key has another name.
        if (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab) {
            this._selectNext(key === Clutter.KEY_Tab ? 1 : -1);
            return Clutter.EVENT_STOP;
        }
        if (!this._selected)
            return Clutter.EVENT_PROPAGATE;

        const large = (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const step = this._cellSize || scaled(large ? LARGE_KEY_STEP : KEY_STEP);
        const { rectangle } = this._selected;
        if (ARROWS[key]) {
            const [x, y] = ARROWS[key];
            const moved = {
                ...rectangle, x: rectangle.x + x * step, y: rectangle.y + y * step,
            };
            // Without a grid, don't stick to other frames on the way.
            this._change(this._selected, this._grids
                ? this._move(moved)
                : keepInside(moved, this._areas[findArea(moved, this._areas)]));
        } else if ([Clutter.KEY_plus, Clutter.KEY_KP_Add, Clutter.KEY_equal].includes(key)) {
            this._change(this._selected, this._resize(rectangle, 1, 1, step, step));
        } else if ([Clutter.KEY_minus, Clutter.KEY_KP_Subtract].includes(key)) {
            this._change(this._selected, this._resize(rectangle, 1, 1, -step, -step));
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        this._save(this._selected);
        return Clutter.EVENT_STOP;
    }
}
