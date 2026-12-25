// What can be shown in a frame, by file name.
const IMAGE_PATTERN = /\.(jpe?g|png|gif|bmp|webp|svg)$/i;
const ANIMATION_PATTERN = /\.(gif|webp)$/i;
const VIDEO_PATTERN = /\.(mp4|m4v|mkv|webm|mov|avi|ogv|mpe?g|wmv|3gp)$/i;

/** Files through which a player shares its latest pictures, used in turns. */
export const getSlotPaths = bufferPath => [0, 1, 2].map(slot => `${bufferPath}-${slot}`);

export const isVideo = name => VIDEO_PATTERN.test(name);
/** Some of these turn out to have only one picture. */
export const isAnimation = name => ANIMATION_PATTERN.test(name);
export const isMedia = name => IMAGE_PATTERN.test(name) || isVideo(name);
