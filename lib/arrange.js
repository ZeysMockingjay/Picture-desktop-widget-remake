// Moving and resizing frames, shared by the desktop and its preview in the
// preferences. A rectangle is { x, y, width, height } in desktop pixels.
import { getGeometry, LIMITS } from './profiles.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function getRectangle(profile) {
    const { width, height } = getGeometry(profile);
    return { x: profile.widgetPositionX, y: profile.widgetPositionY, width, height };
}

export const contains = (rect, x, y) =>
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;

function findMonitor({ x, y, width, height }, monitors) {
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const distance = monitor => Math.hypot(
        centerX - clamp(centerX, monitor.x, monitor.x + monitor.width),
        centerY - clamp(centerY, monitor.y, monitor.y + monitor.height)
    );
    return monitors.reduce((nearest, monitor) =>
        distance(monitor) < distance(nearest) ? monitor : nearest);
}

/** Position closest to the given one where the frame is fully on a monitor. */
export function keepOnMonitor(rect, monitors) {
    if (monitors.length === 0)
        return { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)) };
    const monitor = findMonitor(rect, monitors);
    const fit = (position, size, start, length) =>
        Math.round(clamp(position, start, Math.max(start, start + length - size)));
    return {
        x: fit(rect.x, rect.width, monitor.x, monitor.width),
        y: fit(rect.y, rect.height, monitor.y, monitor.height),
    };
}

// Closest way to line up an edge or the middle with another rectangle.
function snapAxis(position, size, targets, threshold) {
    let best = { position, guide: null };
    let bestDistance = threshold;
    const attempt = (offset, line) => {
        const distance = Math.abs(line - offset - position);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = { position: line - offset, guide: line };
        }
    };
    for (const [start, length] of targets) {
        for (const line of [start, start + length]) {
            attempt(0, line);
            attempt(size, line);
        }
        attempt(size / 2, start + length / 2);
    }
    return best;
}

/**
 * Where a dragged frame should go: lined up with other frames or the monitor
 * when close, and always on a monitor. `guides` are the lines it snapped to.
 */
export function moveRectangle(rect, others, monitors, threshold) {
    const targets = monitors.length > 0
        ? [findMonitor(rect, monitors), ...others]
        : others;
    const horizontal = snapAxis(
        rect.x, rect.width, targets.map(({ x, width }) => [x, width]), threshold
    );
    const vertical = snapAxis(
        rect.y, rect.height, targets.map(({ y, height }) => [y, height]), threshold
    );
    const position = keepOnMonitor(
        { ...rect, x: horizontal.position, y: vertical.position }, monitors
    );
    return {
        ...position,
        guides: { x: horizontal.guide, y: vertical.guide },
    };
}

/**
 * Settings after dragging a handle. `directionX` and `directionY` are -1, 0 or
 * 1: corners keep the shape, sides change it. The opposite side stays in place.
 */
export function resizeProfile(profile, directionX, directionY, deltaX, deltaY) {
    const rect = getRectangle(profile);
    let width = Math.max(1, rect.width + directionX * deltaX);
    let height = Math.max(1, rect.height + directionY * deltaY);
    let ratio = profile.widgetAspectRatio;
    if (directionX && directionY) {
        const scale = Math.max(width / rect.width, height / rect.height);
        width = rect.width * scale;
        height = rect.height * scale;
    } else {
        ratio = clamp(width / height, ...LIMITS.widgetAspectRatio);
        // At the most extreme shape, keep the side that isn't being dragged.
        if (directionX)
            width = height * ratio;
        else
            height = width / ratio;
    }
    const resized = {
        ...profile,
        widgetAspectRatio: ratio,
        widgetSize: clamp(Math.sqrt(width * height), ...LIMITS.widgetSize),
    };
    const { width: newWidth, height: newHeight } = getGeometry(resized);
    const anchor = (start, before, after, direction) => {
        if (direction === 0)
            return Math.round(start + (before - after) / 2);
        return direction < 0 ? start + before - after : start;
    };
    return {
        widgetSize: resized.widgetSize,
        widgetAspectRatio: ratio,
        widgetPositionX: Math.max(0, anchor(rect.x, rect.width, newWidth, directionX)),
        widgetPositionY: Math.max(0, anchor(rect.y, rect.height, newHeight, directionY)),
    };
}

/** Offset of a frame that shakes to show that it can be moved. */
export function getShake(seconds, index, amplitude) {
    // Two sine curves of different speed, and every frame out of step.
    const phase = index * 1.7;
    return {
        x: amplitude * Math.sin(seconds * 2 * Math.PI * 2.3 + phase),
        y: amplitude * Math.sin(seconds * 2 * Math.PI * 2.9 + phase * 1.3),
    };
}
