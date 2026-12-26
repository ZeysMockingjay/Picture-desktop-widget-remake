// Moving and resizing frames. A rectangle is { x, y, width, height } in desktop
// pixels; a grid is { x, y } with the positions of its lines in both directions.
import { getGeometry, LIMITS } from './profiles.js';

const MIN_SIDE = 32;
const [, MAX_RATIO] = LIMITS.widgetAspectRatio;

/** Limit a number to a range. */
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function getRectangle(profile) {
    const { width, height } = getGeometry(profile);
    return { x: profile.widgetPositionX, y: profile.widgetPositionY, width, height };
}

/** The settings for a rectangle. */
export const toProfile = ({ x, y, width, height }) => ({
    widgetPositionX: x,
    widgetPositionY: y,
    widgetSize: Math.sqrt(width * height),
    widgetAspectRatio: width / height,
});

export const contains = (rect, x, y) =>
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;

/** Index of the area that the middle of a rectangle is in or closest to. */
export function findArea({ x, y, width, height }, areas) {
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const distances = areas.map(area => Math.hypot(
        centerX - clamp(centerX, area.x, area.x + area.width),
        centerY - clamp(centerY, area.y, area.y + area.height)
    ));
    return distances.indexOf(Math.min(...distances));
}

/** Closest position where a rectangle is fully inside an area, if it fits. */
export function keepInside(rect, area) {
    const fit = (position, size, start, length) =>
        Math.round(clamp(position, start, Math.max(start, start + length - size)));
    return {
        ...rect,
        x: fit(rect.x, rect.width, area.x, area.width),
        y: fit(rect.y, rect.height, area.y, area.height),
    };
}

/** Move a rectangle into the closest area, if none shows enough of it to drag it. */
export function keepReachable(rect, areas) {
    const overlaps = (position, size, start, length) =>
        Math.min(position + size, start + length) - Math.max(position, start) >=
            Math.min(size, MIN_SIDE);
    const isReachable = areas.some(({ x, y, width, height }) =>
        overlaps(rect.x, rect.width, x, width) && overlaps(rect.y, rect.height, y, height));
    return isReachable || areas.length === 0
        ? rect
        : keepInside(rect, areas[findArea(rect, areas)]);
}

/** Grid that fills an area with whole cells of about the given size. */
export function createGrid(area, cellSize) {
    const divide = (start, length) => {
        const count = Math.max(1, Math.round(length / cellSize));
        return Array.from(
            { length: count + 1 }, (_, index) => Math.round(start + length * index / count)
        );
    };
    return { x: divide(area.x, area.width), y: divide(area.y, area.height) };
}

// The position closest to the given one that puts an edge on one of the lines.
function snapAxis(position, size, lines, threshold = Infinity) {
    let best = position;
    let bestDistance = threshold;
    for (const line of lines) {
        for (const candidate of [line, line - size]) {
            if (Math.abs(candidate - position) < bestDistance) {
                bestDistance = Math.abs(candidate - position);
                best = candidate;
            }
        }
    }
    return best;
}

/** Move a rectangle to the closest place on a grid. */
export const snapToGrid = (rect, grid, area) => keepInside({
    ...rect,
    x: snapAxis(rect.x, rect.width, grid.x),
    y: snapAxis(rect.y, rect.height, grid.y),
}, area);

/** Line a rectangle up with others that are close, and keep it in an area. */
export function snapToOthers(rect, others, area, threshold) {
    const targets = [area, ...others];
    return keepInside({
        ...rect,
        x: snapAxis(rect.x, rect.width,
            targets.flatMap(({ x, width }) => [x, x + width]), threshold),
        y: snapAxis(rect.y, rect.height,
            targets.flatMap(({ y, height }) => [y, y + height]), threshold),
    }, area);
}

// New start and end when one of them is dragged; `direction` tells which.
function dragEdge(start, end, direction, delta, otherSide, bounds, lines) {
    if (direction === 0)
        return [start, end];
    const min = Math.max(MIN_SIDE, Math.ceil(otherSide / MAX_RATIO));
    const max = Math.floor(otherSide * MAX_RATIO);
    const fixed = direction > 0 ? start : end;
    const limit = direction > 0 ? bounds[1] : bounds[0];
    // Never shrink a side only because it already reaches past the screen.
    const room = Math.max(min, Math.min(max, Math.max(
        direction * (limit - fixed), end - start
    )));
    const wanted = end - start + direction * delta;
    const allowed = lines
        ?.map(line => direction * (line - fixed))
        .filter(length => length >= min && length <= room) ?? [];
    const length = allowed.length > 0
        ? allowed.reduce((best, other) =>
            Math.abs(other - wanted) < Math.abs(best - wanted) ? other : best)
        : Math.round(clamp(wanted, min, room));
    return direction > 0 ? [fixed, fixed + length] : [fixed - length, fixed];
}

/**
 * Drag a side or corner of a rectangle; the opposite one stays in place.
 * `directionX` and `directionY` are -1, 0 or 1. With a grid, the dragged sides
 * go to its lines. Without, corners keep the shape.
 */
export function resizeRectangle(rect, directionX, directionY, deltaX, deltaY, area, grid) {
    const { x, y, width, height } = rect;
    if (directionX && directionY && !grid) {
        const roomX = directionX > 0 ? area.x + area.width - x : x + width - area.x;
        const roomY = directionY > 0 ? area.y + area.height - y : y + height - area.y;
        const scale = clamp(
            Math.max(
                (width + directionX * deltaX) / width,
                (height + directionY * deltaY) / height
            ),
            MIN_SIDE / Math.min(width, height),
            Math.max(1, Math.min(roomX / width, roomY / height))
        );
        const newWidth = Math.round(width * scale);
        const newHeight = Math.round(height * scale);
        return {
            x: directionX > 0 ? x : x + width - newWidth,
            y: directionY > 0 ? y : y + height - newHeight,
            width: newWidth,
            height: newHeight,
        };
    }
    const [left, right] = dragEdge(
        x, x + width, directionX, deltaX, height,
        [area.x, area.x + area.width], grid?.x
    );
    const [top, bottom] = dragEdge(
        y, y + height, directionY, deltaY, right - left,
        [area.y, area.y + area.height], grid?.y
    );
    return { x: left, y: top, width: right - left, height: bottom - top };
}
