// Cairo helpers shared by the extension and preferences.
import Cairo from 'cairo';

const SMOOTHING_SECONDS = 0.09;

export function roundedRectangle(cr, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    cr.newPath();
    cr.arc(x + width - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + width - r, y + height - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

/** Radial gradient from [offset, red, green, blue, alpha] stops. */
export function radialGradient(x, y, radius, stops) {
    const gradient = new Cairo.RadialGradient(x, y, 0, x, y, radius);
    for (const stop of stops)
        gradient.addColorStopRGBA(...stop);
    return gradient;
}

export const WHITE = [1, 1, 1];

/** Path for a line whose outer side meets the edge of a rounded rectangle. */
export function edgePath(cr, x, y, width, height, radius, lineWidth) {
    const inset = lineWidth / 2;
    roundedRectangle(
        cr, x + inset, y + inset, width - lineWidth, height - lineWidth, radius - inset
    );
    cr.setLineWidth(lineWidth);
}

/** Stroke the current path with a light centered on a point; strength is 0 to 1. */
export function strokeRimLight(cr, [red, green, blue], { x, y }, reach, strength = 0.75) {
    cr.setSource(radialGradient(x, y, reach, [
        [0, red, green, blue, strength],
        [0.35, red, green, blue, strength * 0.6],
        [1, red, green, blue, 0],
    ]));
    cr.stroke();
}

/** Move a point smoothly towards a target; returns the target on arrival. */
export function easeTowards(position, target, elapsedSeconds) {
    const dx = target.x - position.x;
    const dy = target.y - position.y;
    // The rest of the way is too short to be noticed.
    if (Math.hypot(dx, dy) < 0.3)
        return target;
    const progress = 1 - Math.exp(-elapsedSeconds / SMOOTHING_SECONDS);
    return { x: position.x + dx * progress, y: position.y + dy * progress };
}
