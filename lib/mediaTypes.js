// What can be shown in a frame, by file name.
import GdkPixbuf from 'gi://GdkPixbuf';

const IMAGE_FORMATS = ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'bmp', 'webp', 'svg'];
// These depend on what is installed.
const OPTIONAL_FORMATS = ['heic', 'heif', 'avif', 'jxl', 'tif', 'tiff'];
const ANIMATION_PATTERN = /\.(gif|webp)$/i;
const VIDEO_PATTERN = /\.(mp4|m4v|mkv|webm|mov|avi|ogv|mpe?g|wmv|3gp)$/i;

/** Files through which a player shares its latest pictures, used in turns. */
export const getSlotPaths = bufferPath => [0, 1, 2].map(slot => `${bufferPath}-${slot}`);

export const isVideo = name => VIDEO_PATTERN.test(name);
/** Some of these turn out to have only one picture. */
export const isAnimation = name => ANIMATION_PATTERN.test(name);

/** A function that tells whether a file can be shown on this computer. */
export function createMediaFilter() {
    const supported = new Set(
        GdkPixbuf.Pixbuf.get_formats().flatMap(format => format.get_extensions())
    );
    const formats = [
        ...IMAGE_FORMATS, ...OPTIONAL_FORMATS.filter(format => supported.has(format)),
    ];
    const imagePattern = new RegExp(`\\.(${formats.join('|')})$`, 'i');
    return name => imagePattern.test(name) || isVideo(name);
}
