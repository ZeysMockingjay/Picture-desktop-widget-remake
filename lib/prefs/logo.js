// The logo, drawn in code so that it can react to the pointer: a desktop in
// silver with several pictures on it, and one of them in gold.
import Cairo from 'cairo';

import { edgePath, radialGradient, roundedRectangle, strokeRimLight, WHITE } from '../drawing.js';
import { createGlowArea } from './glowIcons.js';

// Coordinates below are for a logo of this size.
const DESIGN_SIZE = 128;
const TILE = [6, 6, 116, 116, 30];
const LINE_WIDTH = 6;
const SCREEN = [27, 29, 74, 56, 13];
const STAND = { left: 52, right: 76, y: 98 };
// The frames on the desktop. The large one shows a mountain.
const LARGE_FRAME = [37, 39, 30, 36, 5];
const SMALL_FRAME = [72, 39, 19, 15.5, 4.5];
const GOLDEN_FRAME = [72, 59.5, 19, 15.5, 4.5];
// Relative to the large frame, from left to right.
const MOUNTAIN = [[0, 0.86], [0.36, 0.42], [0.6, 0.74], [0.74, 0.58], [1, 0.88]];

// Silver that is bright where the light comes from.
function createSilver() {
    const silver = new Cairo.LinearGradient(34, 28, 94, 102);
    silver.addColorStopRGBA(0, 0.99, 0.99, 1, 1);
    silver.addColorStopRGBA(0.45, 0.8, 0.81, 0.84, 1);
    silver.addColorStopRGBA(1, 0.52, 0.53, 0.57, 1);
    return silver;
}

function createGold(x, y, radius) {
    const gold = new Cairo.LinearGradient(x - radius, y - radius, x + radius, y + radius);
    gold.addColorStopRGBA(0, 1, 0.88, 0.58, 1);
    gold.addColorStopRGBA(1, 0.83, 0.59, 0.2, 1);
    return gold;
}

function drawTile(cr, light) {
    roundedRectangle(cr, ...TILE);
    const tile = new Cairo.LinearGradient(0, 6, 0, 122);
    tile.addColorStopRGBA(0, 0.15, 0.155, 0.175, 1);
    tile.addColorStopRGBA(1, 0.035, 0.035, 0.045, 1);
    cr.setSource(tile);
    cr.fillPreserve();
    // Light that falls in from the corner, and the one of the pointer
    cr.setSource(radialGradient(30, 14, 96, [
        [0, 0.72, 0.78, 0.9, 0.26], [0.5, 0.72, 0.78, 0.9, 0.07], [1, 0.72, 0.78, 0.9, 0],
    ]));
    cr.fillPreserve();
    cr.setSource(radialGradient(light.x, light.y, DESIGN_SIZE * 0.6, [
        [0, ...WHITE, 0.14], [1, ...WHITE, 0],
    ]));
    cr.fill();
    edgePath(cr, ...TILE, 1.5);
    cr.setSourceRGBA(...WHITE, 0.13);
    cr.strokePreserve();
    strokeRimLight(cr, WHITE, light, DESIGN_SIZE * 0.6);
}

function drawMountain(cr, [x, y, width, height, radius]) {
    cr.save();
    roundedRectangle(cr, x, y, width, height, radius);
    cr.clip();
    cr.moveTo(x, y + height);
    for (const [left, top] of MOUNTAIN) {
        cr.lineTo(x + width * left, y + height * top);
    }
    cr.lineTo(x + width, y + height);
    cr.closePath();
    cr.setSourceRGB(0.085, 0.087, 0.1);
    cr.fill();
    cr.restore();
}

function drawMark(cr) {
    cr.setSource(createSilver());
    cr.setLineWidth(LINE_WIDTH);
    cr.setLineCap(Cairo.LineCap.ROUND);
    roundedRectangle(cr, ...SCREEN);
    cr.stroke();
    cr.moveTo(STAND.left, STAND.y);
    cr.lineTo(STAND.right, STAND.y);
    cr.stroke();

    for (const frame of [LARGE_FRAME, SMALL_FRAME]) {
        roundedRectangle(cr, ...frame);
        cr.fill();
    }
    drawMountain(cr, LARGE_FRAME);

    const [x, y, width, height] = GOLDEN_FRAME;
    roundedRectangle(cr, ...GOLDEN_FRAME);
    cr.setSource(createGold(x + width / 2, y + height / 2, width / 2));
    cr.fill();
}

/** Draws the logo with a light at a place. */
export function drawLogo(cr, size, { x, y }) {
    const scale = size / DESIGN_SIZE;
    cr.save();
    cr.scale(scale, scale);
    drawTile(cr, { x: x / scale, y: y / scale });
    drawMark(cr);
    cr.restore();
}

export function createLogo(size) {
    const logo = createGlowArea(size, (cr, light) => drawLogo(cr, size, light));
    // Keep the light exactly under the pointer.
    logo.lightRange = size / 2;
    return logo;
}
