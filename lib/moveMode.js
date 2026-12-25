import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { contains, getShake, moveRectangle } from './arrange.js';
import { prefersReducedMotion } from './rimLight.js';

const FADE_MS = 200;
const SHAKE_PIXELS = 1.5;
const SNAP_DISTANCE = 10;
const BAR_MARGIN = 24;

/**
 * Lets the user drag the frames around on the desktop. Until it is finished,
 * the frames are on a copy of the wallpaper that covers all windows.
 */
export class MoveMode {
    /**
     * @param {Frame[]} frames - from back to front
     * @param {object} callbacks
     * @param {Function} callbacks.onMoved - called with a frame and its position
     * @param {Function} callbacks.onDone - the user wants to finish
     */
    constructor(frames, { onMoved, onDone }) {
        this._frames = frames.filter(frame => frame.actor.visible);
        this._onMoved = onMoved;
        this._onDone = onDone;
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
        this._addBackgrounds();
        for (const frame of this._frames) {
            this._home = frame.actor.get_parent();
            this._home.remove_child(frame.actor);
            this._layer.add_child(frame.actor);
            frame.setLifted(true);
        }
        this._addBar();

        this._layer.connect('event', (_actor, event) => this._onEvent(event));
        this._grab = Main.pushModal(this._layer);
        this._layer.grab_key_focus();
        this._layer.ease({ opacity: 255, duration: FADE_MS });
        Main.layoutManager.connectObject('monitors-changed', () => onDone(), this);
        this._startShaking();
    }

    /** Put the frames back on the desktop. */
    destroy() {
        this._timeline?.stop();
        this._timeline = null;
        Main.layoutManager.disconnectObject(this);
        Main.popModal(this._grab);
        for (const frame of this._frames) {
            // Deleted in the meantime.
            if (frame.actor.get_parent() !== this._layer)
                continue;
            frame.setLifted(false);
            frame.actor.set({ translation_x: 0, translation_y: 0 });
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
    }

    _addBar() {
        const bar = new St.BoxLayout({
            style: 'background-color: rgba(30, 30, 34, 0.92); color: white;' +
                'border-radius: 99px; padding: 8px 8px 8px 20px; spacing: 16px;',
        });
        bar.add_child(new St.Label({
            text: _('Drag your frames into place'),
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const button = new St.Button({
            label: _('Done'),
            style: 'background-color: white; color: #1e1e22; font-weight: bold;' +
                'border-radius: 99px; padding: 6px 18px;',
        });
        button.connect('clicked', () => this._onDone());
        bar.add_child(button);
        this._layer.add_child(bar);
        this._bar = bar;

        const area = Main.layoutManager.getWorkAreaForMonitor(
            Main.layoutManager.primaryIndex
        );
        const [, width] = bar.get_preferred_width(-1);
        const [, height] = bar.get_preferred_height(-1);
        bar.set_position(
            Math.round(area.x + (area.width - width) / 2),
            Math.round(area.y + area.height - height - BAR_MARGIN)
        );
    }

    _startShaking() {
        if (prefersReducedMotion() || !St.Settings.get().enable_animations)
            return;
        this._timeline = Clutter.Timeline.new_for_actor(this._layer, 1000);
        this._timeline.set_repeat_count(-1);
        let seconds = 0;
        this._timeline.connect('new-frame', timeline => {
            seconds += timeline.get_delta() / 1000;
            this._frames.forEach((frame, index) => {
                const still = frame === this._drag?.frame;
                const { x, y } = getShake(seconds, index, still ? 0 : SHAKE_PIXELS);
                frame.actor.set({ translation_x: x, translation_y: y });
            });
        });
        this._timeline.start();
    }

    _onEvent(event) {
        // Leave the Done button alone.
        if (!this._drag && this._isOnBar(event))
            return Clutter.EVENT_PROPAGATE;
        switch (event.type()) {
        case Clutter.EventType.KEY_PRESS:
            if (![Clutter.KEY_Escape, Clutter.KEY_Return, Clutter.KEY_KP_Enter]
                .includes(event.get_key_symbol()))
                return Clutter.EVENT_PROPAGATE;
            this._onDone();
            return Clutter.EVENT_STOP;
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

    _isOnBar(event) {
        const { x, y, width, height } = this._bar;
        return event.type() !== Clutter.EventType.KEY_PRESS &&
            contains({ x, y, width, height }, ...event.get_coords());
    }

    _startDrag(x, y) {
        if (this._drag)
            return;
        const frame = this._frames.findLast(({ rectangle }) => contains(rectangle, x, y));
        if (!frame)
            return;
        const { rectangle } = frame;
        this._drag = { frame, x: x - rectangle.x, y: y - rectangle.y };
        // In front of the others while it moves.
        this._frames = [...this._frames.filter(other => other !== frame), frame];
        this._layer.set_child_below_sibling(frame.actor, this._bar);
    }

    _moveDrag(x, y) {
        if (!this._drag)
            return;
        const { frame } = this._drag;
        const others = this._frames
            .filter(other => other !== frame)
            .map(({ rectangle }) => rectangle);
        const position = moveRectangle(
            { ...frame.rectangle, x: x - this._drag.x, y: y - this._drag.y },
            others, Main.layoutManager.monitors, SNAP_DISTANCE
        );
        frame.actor.set_position(position.x, position.y);
    }

    _endDrag() {
        if (!this._drag)
            return;
        const { frame } = this._drag;
        this._drag = null;
        this._onMoved(frame, frame.rectangle);
    }
}
