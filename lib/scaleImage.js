#!/usr/bin/env -S gjs -m
// Helper process: gjs -m scaleImage.js SOURCE TARGET WIDTH HEIGHT
// Writes SOURCE as an upright PNG of exactly WIDTH x HEIGHT pixels, cropped to fit.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const HEADER_BYTES = 256 * 1024;
const ORIENTATION_TAG = 0x0112;
const MAX_PIXELS = 400 * 1000 * 1000;

// EXIF orientation (1 to 8) of a JPEG file; 1 means upright or unknown.
function readJpegOrientation(path) {
    const bytes = Gio.File.new_for_path(path).read(null)
        .read_bytes(HEADER_BYTES, null).toArray();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint16(0) !== 0xffd8)
        return 1;

    // Walk the segments up to the image data, looking for "Exif".
    let segment = 2;
    while (view.getUint8(segment) === 0xff && view.getUint8(segment + 1) !== 0xda) {
        if (view.getUint8(segment + 1) === 0xe1 &&
            view.getUint32(segment + 4) === 0x45786966) {
            const tiff = segment + 10;
            const littleEndian = view.getUint16(tiff) === 0x4949;
            const directory = tiff + view.getUint32(tiff + 4, littleEndian);
            const count = view.getUint16(directory, littleEndian);
            for (let i = 0; i < count; i++) {
                const entry = directory + 2 + i * 12;
                if (view.getUint16(entry, littleEndian) === ORIENTATION_TAG)
                    return view.getUint16(entry + 8, littleEndian);
            }
        }
        segment += 2 + view.getUint16(segment + 2);
    }
    return 1;
}

function loadUpright(path, targetWidth, targetHeight) {
    const [format, fullWidth, fullHeight] = GdkPixbuf.Pixbuf.get_file_info(path);
    if (fullWidth * fullHeight > MAX_PIXELS)
        throw new Error(`${path} is too large`);
    if (format?.is_scalable() && fullWidth > 0 && fullHeight > 0) {
        // Vector images are sharp at any size, so load them at the final one.
        const scale = Math.max(targetWidth / fullWidth, targetHeight / fullHeight);
        return GdkPixbuf.Pixbuf.new_from_file_at_scale(
            path, Math.ceil(fullWidth * scale), Math.ceil(fullHeight * scale), false
        );
    }

    const image = GdkPixbuf.Pixbuf.new_from_file(path);
    // Some loaders miss the orientation of photos taken with phones.
    if ((image.get_option('orientation') ?? '1') === '1') {
        let orientation = 1;
        try {
            orientation = readJpegOrientation(path);
        } catch {
            // Reading past the end: a damaged or very short file.
        }
        image.remove_option('orientation');
        image.set_option('orientation', `${orientation}`);
    }
    return image.apply_embedded_orientation();
}

const [source, target] = ARGV;
const [width, height] = ARGV.slice(2).map(Number);

const original = loadUpright(source, width, height);
const scale = Math.max(width / original.width, height / original.height);
const image = GdkPixbuf.Pixbuf.new(
    GdkPixbuf.Colorspace.RGB, original.has_alpha, 8, width, height
);
original.scale(
    image, 0, 0, width, height,
    (width - original.width * scale) / 2,
    (height - original.height * scale) / 2,
    scale, scale, GdkPixbuf.InterpType.BILINEAR
);

// Rename when complete, so an interrupted run never leaves a broken image. The
// extension and its preferences may both be preparing the same one.
const temporary = `${target}.${GLib.uuid_string_random()}.tmp`;
image.savev(temporary, 'png', [], []);
if (GLib.rename(temporary, target) !== 0)
    throw new Error(`Unable to write ${target}`);
