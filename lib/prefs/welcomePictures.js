// Pictures for the welcome guide: frames with painted pictures on a desktop.
import Cairo from 'cairo';

import { edgePath, radialGradient, roundedRectangle, WHITE } from '../drawing.js';
import {
    between, CARD_HEIGHT, CARD_WIDTH, createCardPicture, createPicture, drawDesktop,
    drawHighlight, drawPointer, HEIGHT, mix, WIDTH,
} from './guidePictures.js';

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

function paintSunset(cr, box) {
    const [x, y, width, height] = box;
    paintSky(cr, box, [0.98, 0.76, 0.34], [0.96, 0.45, 0.32]);
    cr.arc(x + width / 2, y + height * 0.4, width * 0.2, 0, 2 * Math.PI);
    cr.setSourceRGB(1, 0.95, 0.82);
    cr.fill();
    paintHill(cr, box, [0.72, 0.6, 0.8, 0.7], [0.78, 0.3, 0.32]);
    paintHill(cr, box, [0.86, 0.92, 0.74, 0.84], [0.55, 0.2, 0.33]);
}

function paintMountains(cr, box) {
    paintSky(cr, box, [0.4, 0.66, 0.96], [0.72, 0.86, 1]);
    paintMountain(cr, box, [0.42, 0.7, 0.42], [0.36, 0.5, 0.78]);
    paintMountain(cr, box, [0.28, 0.36, 0.48], [0.95, 0.97, 1]);
}

function paintMeadow(cr, box) {
    paintSky(cr, box, [0.75, 0.93, 0.85], [0.42, 0.79, 0.6]);
    paintHill(cr, box, [0.6, 0.4, 0.72, 0.58], [0.3, 0.68, 0.48]);
    paintHill(cr, box, [0.8, 0.9, 0.6, 0.78], [0.17, 0.52, 0.38]);
}

const PICTURES = [paintSunset, paintMountains, paintMeadow];
const GRID = 23;

// Pictures are painted one on top of the other: [function, opacity].
function drawFrame(cr, box, radius, ...pictures) {
    for (let spread = 1; spread < 6; spread += 1.5) {
        const [x, y, width, height] = box;
        roundedRectangle(cr, x - spread, y - spread + 3,
            width + 2 * spread, height + 2 * spread, radius + spread);
        cr.setSourceRGBA(0, 0, 0.08, 0.06);
        cr.fill();
    }
    cr.save();
    roundedRectangle(cr, ...box, radius);
    cr.clip();
    for (const [paint, opacity] of pictures) {
        cr.pushGroup();
        paint(cr, box);
        cr.popGroupToSource();
        cr.paintWithAlpha(opacity);
    }
    cr.restore();
}

function drawFolder(cr, x, y) {
    roundedRectangle(cr, x, y, 46, 30, 8);
    cr.setSourceRGB(0.86, 0.55, 0.22);
    cr.fill();
    roundedRectangle(cr, x, y + 9, 104, 70, 10);
    cr.fill();
}

// Pictures come out of a folder, one after the other.
export const createFolderPicture = description => createPicture((_area, cr, time) => {
    const step = Math.floor(time * PICTURES.length) % PICTURES.length;
    const share = time * PICTURES.length % 1;
    const next = PICTURES[(step + 1) % PICTURES.length];
    const frame = [206, 36, 210, HEIGHT - 72];
    drawDesktop(cr);
    drawFrame(cr, frame, 20, [PICTURES[step], 1], [next, between(share, 0.72, 0.98)]);

    const [folderX, folderY] = [44, 82];
    drawFolder(cr, folderX, folderY);
    // The others wait in the folder; the next one flies to the frame.
    const fly = between(share, 0.35, 0.78);
    const last = PICTURES[(step + 2) % PICTURES.length];
    drawFrame(cr, [folderX + 14, folderY - 4, 44, 44], 7, [last, 1]);
    if (fly < 1) {
        const size = mix(44, 120, fly);
        const x = mix(folderX + 48, frame[0] + frame[2] / 2 - 60, fly);
        const y = mix(folderY - 10, frame[1] + frame[3] / 2 - 60, fly) - 26 * Math.sin(Math.PI * fly);
        cr.pushGroup();
        drawFrame(cr, [x, y, size, size], mix(7, 16, fly), [next, 1]);
        cr.popGroupToSource();
        cr.paintWithAlpha(1 - between(share, 0.68, 0.78));
    }
    roundedRectangle(cr, folderX, folderY + 28, 104, 51, 10);
    cr.setSourceRGB(0.98, 0.7, 0.32);
    cr.fill();
}, description, { stillTime: 0.05, seconds: 7.5 });

// The pointer moves a frame, then pulls its corner. Both snap to the grid.
export const createArrangePicture = description => createPicture((_area, cr, time) => {
    const snap = value => Math.round(value / GRID) * GRID;
    const reach = between(time, 0.02, 0.12);
    const move = between(time, 0.17, 0.38);
    const toCorner = between(time, 0.44, 0.54);
    const pull = between(time, 0.58, 0.74);
    const back = between(time, 0.88, 0.99);
    drawDesktop(cr);
    cr.save();
    roundedRectangle(cr, 0, 0, WIDTH, HEIGHT, 16);
    cr.clip();
    for (let x = GRID; x < WIDTH; x += GRID) {
        for (let y = GRID; y < HEIGHT; y += GRID) {
            cr.arc(x, y, 1, 0, 2 * Math.PI);
            cr.setSourceRGBA(...WHITE, 0.3);
            cr.fill();
        }
    }
    cr.restore();
    drawFrame(cr, [GRID * 2, GRID * 2, GRID * 6, GRID * 6], 16, [paintSunset, 1]);

    // It ends where it begins.
    const isBack = back > 0;
    const x = isBack ? mix(GRID * 9, GRID * 12, back) : snap(mix(GRID * 12, GRID * 9, move));
    const y = isBack ? mix(GRID * 2, GRID * 5, back) : snap(mix(GRID * 5, GRID * 2, move));
    const width = isBack ? mix(GRID * 8, GRID * 5, back) : snap(mix(GRID * 5, GRID * 8, pull));
    const height = isBack ? mix(GRID * 6, GRID * 3, back) : snap(mix(GRID * 3, GRID * 6, pull));
    drawFrame(cr, [x, y, width, height], 16, [paintMountains, 1]);
    edgePath(cr, x, y, width, height, 16, 2);
    cr.setSourceRGBA(...WHITE, 0.9 * (1 - back));
    cr.stroke();
    cr.arc(x + width - 3, y + height - 3, 5, 0, 2 * Math.PI);
    cr.setSourceRGBA(...WHITE, 1 - back);
    cr.fill();

    const frameX = mix(GRID * 12, GRID * 9, move) + 50;
    const frameY = mix(GRID * 5, GRID * 2, move) + 34;
    const cornerX = GRID * 9 + mix(GRID * 5, GRID * 8, pull) - 3;
    const cornerY = GRID * 2 + mix(GRID * 3, GRID * 6, pull) - 3;
    const start = [400, 205];
    const at = (from, frame, corner) =>
        mix(mix(mix(from, frame, reach), corner, toCorner), from, back);
    const hold = between(time, 0.12, 0.15) - between(time, 0.39, 0.42) +
        between(time, 0.54, 0.57) - between(time, 0.75, 0.78);
    drawPointer(cr, at(start[0], frameX, cornerX), at(start[1], frameY, cornerY), 0, hold);
}, description, { stillTime: 0.5, seconds: 7 });

/** A frame on the card of a design, with the pointer moving over it. */
export const createDesignPicture = (isHighlighted, description) =>
    createCardPicture((_area, cr, time) => {
        const box = [52, 22, CARD_WIDTH - 104, CARD_HEIGHT - 44];
        const angle = 2 * Math.PI * time;
        const pointer = {
            x: CARD_WIDTH / 2 + 84 * Math.cos(angle), y: CARD_HEIGHT / 2 + 48 * Math.sin(angle),
        };
        drawDesktop(cr, CARD_WIDTH, CARD_HEIGHT);
        drawFrame(cr, box, 16, [paintMeadow, 1]);
        if (isHighlighted) {
            roundedRectangle(cr, ...box, 16);
            cr.setSource(radialGradient(pointer.x, pointer.y, 110, [
                [0, ...WHITE, 0.3], [0.4, ...WHITE, 0.14], [1, ...WHITE, 0],
            ]));
            cr.fill();
            drawHighlight(cr, [...box, 16], pointer, 140);
        }
        drawPointer(cr, pointer.x, pointer.y);
    }, description);
