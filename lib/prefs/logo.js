// The logo, drawn in code so that it can react to the pointer: a desktop with
// three picture frames.
import Cairo from 'cairo';

import { edgePath, radialGradient, roundedRectangle, strokeRimLight, WHITE } from '../drawing.js';
import { createGlowArea } from './glowIcons.js';

// Coordinates below are for a logo of this size.
const DESIGN_SIZE = 128;
const DESKTOP = [6, 6, 116, 116, 30];

// Colors from top to bottom.
function paintSky(cr, [, y, , height], top, bottom) {
    const sky = new Cairo.LinearGradient(0, y, 0, y + height);
    sky.addColorStopRGBA(0, ...top, 1);
    sky.addColorStopRGBA(1, ...bottom, 1);
    cr.setSource(sky);
    cr.paint();
}

// Heights are relative to the picture: at its sides, then where the hill bends.
function paintHill(cr, [x, y, width, height], [left, bend1, bend2, right], color) {
    cr.moveTo(x, y + height);
    cr.lineTo(x, y + height * left);
    cr.curveTo(
        x + width * 0.35, y + height * bend1, x + width * 0.65, y + height * bend2,
        x + width, y + height * right
    );
    cr.lineTo(x + width, y + height);
    cr.closePath();
    cr.setSourceRGB(...color);
    cr.fill();
}

// Also relative to the picture; `spread` is half of the width at the bottom.
function paintMountain(cr, [x, y, width, height], [top, summit, spread], color) {
    cr.moveTo(x + width * (summit - spread), y + height);
    cr.lineTo(x + width * summit, y + height * top);
    cr.lineTo(x + width * (summit + spread), y + height);
    cr.closePath();
    cr.setSourceRGB(...color);
    cr.fill();
}

export function paintSunset(cr, box) {
    const [x, y, width, height] = box;
    paintSky(cr, box, [0.98, 0.76, 0.34], [0.96, 0.45, 0.32]);
    cr.arc(x + width / 2, y + height * 0.4, width * 0.2, 0, 2 * Math.PI);
    cr.setSourceRGB(1, 0.95, 0.82);
    cr.fill();
    paintHill(cr, box, [0.72, 0.6, 0.8, 0.7], [0.78, 0.3, 0.32]);
    paintHill(cr, box, [0.86, 0.92, 0.74, 0.84], [0.55, 0.2, 0.33]);
}

export function paintMountains(cr, box) {
    paintSky(cr, box, [0.4, 0.66, 0.96], [0.72, 0.86, 1]);
    paintMountain(cr, box, [0.42, 0.7, 0.42], [0.36, 0.5, 0.78]);
    paintMountain(cr, box, [0.28, 0.36, 0.48], [0.95, 0.97, 1]);
}

export function paintMeadow(cr, box) {
    paintSky(cr, box, [0.75, 0.93, 0.85], [0.42, 0.79, 0.6]);
    paintHill(cr, box, [0.6, 0.4, 0.72, 0.58], [0.3, 0.68, 0.48]);
    paintHill(cr, box, [0.8, 0.9, 0.6, 0.78], [0.17, 0.52, 0.38]);
}

const FRAMES = [
    { box: [23, 26, 39, 76, 11], paint: paintSunset },
    { box: [68, 26, 37, 31, 9.5], paint: paintMountains },
    { box: [68, 63, 37, 39, 9.5], paint: paintMeadow },
];

function setLight(cr, { x, y }, strength) {
    cr.setSource(radialGradient(x, y, DESIGN_SIZE * 0.6, [
        [0, ...WHITE, strength],
        [1, ...WHITE, 0],
    ]));
}

function drawEdge(cr, box, light, opacity) {
    edgePath(cr, ...box, 1.5);
    cr.setSourceRGBA(...WHITE, opacity);
    cr.strokePreserve();
    strokeRimLight(cr, WHITE, light, DESIGN_SIZE * 0.6);
}

// Cairo can't blur, so layer a few faint shapes of growing size.
function drawShadow(cr, [x, y, width, height, radius]) {
    for (let spread = 0.7; spread < 3; spread += 0.7) {
        roundedRectangle(cr, x - spread, y - spread + 1.5,
            width + 2 * spread, height + 2 * spread, radius + spread);
        cr.setSourceRGBA(0, 0, 0.08, 0.055);
        cr.fill();
    }
}

/** Draw the logo with a light at a place. */
export function drawLogo(cr, size, { x, y }) {
    const scale = size / DESIGN_SIZE;
    const light = { x: x / scale, y: y / scale };
    cr.save();
    cr.scale(scale, scale);

    roundedRectangle(cr, ...DESKTOP);
    const desktop = new Cairo.LinearGradient(0, 6, 40, 122);
    desktop.addColorStopRGBA(0, 0.16, 0.56, 0.42, 1);
    desktop.addColorStopRGBA(0.6, 0.1, 0.47, 0.47, 1);
    desktop.addColorStopRGBA(1, 0.09, 0.38, 0.55, 1);
    cr.setSource(desktop);
    cr.fillPreserve();
    setLight(cr, light, 0.24);
    cr.fill();
    drawEdge(cr, DESKTOP, light, 0.3);

    for (const { box, paint } of FRAMES) {
        drawShadow(cr, box);
        cr.save();
        roundedRectangle(cr, ...box);
        cr.clip();
        paint(cr, box);
        setLight(cr, light, 0.26);
        cr.paint();
        cr.restore();
        drawEdge(cr, box, light, 0.4);
    }
    cr.restore();
}

export function createLogo(size) {
    const logo = createGlowArea(size, (cr, light) => drawLogo(cr, size, light));
    // Keep the light exactly under the pointer.
    logo.lightRange = size / 2;
    return logo;
}
