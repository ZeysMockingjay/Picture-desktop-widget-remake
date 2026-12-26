// The highlight of a frame: a line on its edge, and a light that can follow the
// pointer. Thickness is in logical pixels, strengths and the size are in percent.
import { edgePath, radialGradient, roundedRectangle, strokeRimLight, WHITE } from './drawing.js';

/**
 * Soft looks like the line of Slipdock. That one is on a plain dark background; on a
 * photo, a line has to be stronger for the same look.
 */
export const STYLES = {
    none: { lineStrength: 0 },
    soft: { lineWidth: 2, lineStrength: 15, lightStrength: 40 },
    fine: { lineWidth: 1, lineStrength: 30, lightStrength: 62 },
};

/** All settings that belong to the highlight. */
export const HIGHLIGHT_KEYS =
    ['lineWidth', 'lineStrength', 'highlight', 'glow', 'lightStrength', 'lightSize'];

/** The two looks to choose from in the welcome guide. New frames get the chosen one. */
export const DESIGNS = {
    // Like pictures elsewhere in GNOME: only the picture
    gnome: {
        lineWidth: 2, lineStrength: 0, highlight: false, glow: false, lightStrength: 40, lightSize: 100,
    },
    highlight: { ...STYLES.soft, highlight: true, glow: true, lightSize: 100 },
};

/** Name of the design that new frames get. */
export const getDesign = settings =>
    settings.get_string('design') === 'highlight' ? 'highlight' : 'gnome';

/** Name of a frame's style, or undefined if its line was changed by hand. */
export function findStyle({ lineWidth, lineStrength }) {
    if (lineStrength === 0)
        return 'none';
    return Object.keys(STYLES).find(name =>
        STYLES[name].lineWidth === lineWidth && STYLES[name].lineStrength === lineStrength);
}

// Reach of the light on the edge and on the picture, relative to the diagonal.
const EDGE_REACH = 0.65;
const GLOW_REACH = 0.6;
// A large circle, much fainter than the light on the edge.
const GLOW_SHARE = 0.25;

/** How far from a frame its light is still visible. */
export const getLightReach = (width, height, { lightSize }) =>
    Math.hypot(width, height) * EDGE_REACH * lightSize / 100;

/** Draw the line that is always on the edge. */
export function drawLine(cr, { x, y, width, height, radius }, { lineWidth, lineStrength }) {
    if (lineStrength === 0)
        return;
    edgePath(cr, x, y, width, height, radius, lineWidth);
    cr.setSourceRGBA(...WHITE, lineStrength / 100);
    cr.stroke();
}

/** Light up the line near a point. */
export function drawEdgeLight(cr, light, { x, y, width, height, radius }, highlight) {
    edgePath(cr, x, y, width, height, radius, highlight.lineWidth);
    strokeRimLight(
        cr, WHITE, light, getLightReach(width, height, highlight), highlight.lightStrength / 100
    );
}

/** Draw a circle of light on the picture. */
export function drawGlow(cr, light, { x, y, width, height, radius }, highlight) {
    const strength = highlight.lightStrength / 100 * GLOW_SHARE;
    const reach = Math.hypot(width, height) * GLOW_REACH * highlight.lightSize / 100;
    roundedRectangle(cr, x, y, width, height, radius);
    // Fades out slowly, so that no edge is visible.
    cr.setSource(radialGradient(light.x, light.y, reach, [
        [0, ...WHITE, strength],
        [0.3, ...WHITE, strength * 0.7],
        [0.65, ...WHITE, strength * 0.2],
        [1, ...WHITE, 0],
    ]));
    cr.fill();
}
