// The project logo, drawn in code so that it can react to the pointer.
import Cairo from 'cairo';

import {
    radialGradient, roundedRectangle, strokeRimLight, WHITE,
} from '../drawing.js';
import { createGlowArea } from './glowIcons.js';

// Coordinates below are for a logo of this size.
const DESIGN_SIZE = 128;
const RIM_WIDTH = 1.5;
const FRAMES = [
    {
        x: 7, y: 6, width: 70, height: 115, radius: 18,
        top: [0.26, 0.55, 0.35], bottom: [0.13, 0.44, 0.31],
    },
    {
        x: 84, y: 6, width: 37, height: 43, radius: 14,
        top: [0.7, 0.58, 0.36], bottom: [0.55, 0.46, 0.23],
    },
    {
        x: 84, y: 57, width: 37, height: 64, radius: 16,
        top: [0.66, 0.76, 0.76], bottom: [0.32, 0.6, 0.68],
    },
];

export function createLogo(size) {
    const logo = createGlowArea(size, (cr, light) => {
        const scale = size / DESIGN_SIZE;
        cr.scale(scale, scale);
        const x = light.x / scale;
        const y = light.y / scale;
        for (const frame of FRAMES) {
            roundedRectangle(
                cr, frame.x, frame.y, frame.width, frame.height, frame.radius
            );
            const color = new Cairo.LinearGradient(
                0, frame.y, 0, frame.y + frame.height
            );
            color.addColorStopRGBA(0, ...frame.top, 1);
            color.addColorStopRGBA(1, ...frame.bottom, 1);
            cr.setSource(color);
            cr.fillPreserve();
            cr.setSource(radialGradient(x, y, DESIGN_SIZE * 0.6, [
                [0, 1, 1, 1, 0.28],
                [1, 1, 1, 1, 0],
            ]));
            cr.fill();

            const inset = RIM_WIDTH / 2;
            roundedRectangle(
                cr, frame.x + inset, frame.y + inset, frame.width - RIM_WIDTH,
                frame.height - RIM_WIDTH, frame.radius - inset
            );
            cr.setLineWidth(RIM_WIDTH);
            strokeRimLight(cr, WHITE, { x, y }, DESIGN_SIZE * 0.75);
        }
    });
    // Keep the light exactly under the pointer.
    logo.lightRange = size / 2;
    return logo;
}
