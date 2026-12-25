// Video decoding for the helper processes. Not used by the shell itself.
import Gst from 'gi://Gst?version=1.0';

const PLAY_VIDEO = 1;
const PLAY_AUDIO = 2;

/** Player whose "sink" gives upright RGBA frames of width x height, cropped to fit. */
export function createVideoPlayer(uri, width, height, maxRate, withSound) {
    Gst.init(null);
    const video = Gst.parse_bin_from_description(
        'videoconvert ! videoflip video-direction=auto ! ' +
        `aspectratiocrop aspect-ratio=${width}/${height} ! ` +
        `videorate drop-only=true max-rate=${maxRate} ! videoscale ! videoconvert ! ` +
        `video/x-raw,format=RGBA,width=${width},height=${height},pixel-aspect-ratio=1/1 ! ` +
        'appsink name=sink max-buffers=1 drop=true',
        true
    );
    const player = Gst.ElementFactory.make('playbin', null);
    player.uri = uri;
    player.flags = PLAY_VIDEO | (withSound ? PLAY_AUDIO : 0);
    player.video_sink = video;
    // Otherwise it opens an audio device even without sound, which can hang.
    if (!withSound)
        player.audio_sink = Gst.ElementFactory.make('fakesink', null);
    return { player, sink: video.get_by_name('sink') };
}

/** Pixels of a frame, or null. */
export function getPixels(sample) {
    const buffer = sample?.get_buffer();
    return buffer ? buffer.extract_dup(0, buffer.get_size()) : null;
}

/** One frame from near the start; the very first one is often black. */
export function readStill(uri, width, height) {
    const { player, sink } = createVideoPlayer(uri, width, height, 30, false);
    const waitUntilReady = () => {
        const [result] = player.get_state(15 * Gst.SECOND);
        if (result === Gst.StateChangeReturn.FAILURE ||
            result === Gst.StateChangeReturn.ASYNC)
            throw new Error(`Unable to play ${uri}`);
    };
    try {
        player.set_state(Gst.State.PAUSED);
        waitUntilReady();
        const [known, duration] = player.query_duration(Gst.Format.TIME);
        if (known && duration > 0) {
            player.seek_simple(
                Gst.Format.TIME, Gst.SeekFlags.FLUSH | Gst.SeekFlags.KEY_UNIT,
                Math.min(Gst.SECOND, Math.floor(duration / 10))
            );
            waitUntilReady();
        }
        const pixels = getPixels(sink.emit('try-pull-preroll', 5 * Gst.SECOND));
        if (!pixels)
            throw new Error(`No picture in ${uri}`);
        return pixels;
    } finally {
        player.set_state(Gst.State.NULL);
    }
}
