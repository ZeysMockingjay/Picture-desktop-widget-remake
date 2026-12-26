#!/usr/bin/env -S gjs -m
// Helper process: gjs -m playMedia.js SOURCE BUFFER WIDTH HEIGHT OPTIONS
// Plays an animation or video. Each picture is written to one of the files BUFFER-0
// to BUFFER-2, then the number of that file to standard output. Options are
// JSON; changes to them are read from standard input, one object per line.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix?version=2.0';
import GLib from 'gi://GLib';
import System from 'system';

import { getSlotPaths, isVideo } from './mediaTypes.js';

const MAX_RATE = 30;
const MIN_FRAME_MS = 20;
// Pictures are large, but look small to the garbage collector.
const FRAMES_PER_COLLECTION = 20;

const [source, bufferPath] = ARGV;
const [width, height] = ARGV.slice(2, 4).map(Number);
const options = JSON.parse(ARGV[4]);
const loop = new GLib.MainLoop(null, false);
let exitCode = 0;
let stopPlaying = () => {};

function quit(code = 0) {
    exitCode = code;
    loop.quit();
}

class FrameWriter {
    constructor() {
        this._slot = 0;
        this._count = 0;
        this._streams = getSlotPaths(bufferPath).map(path => {
            const stream = Gio.File.new_for_path(path)
                .create_readwrite(Gio.FileCreateFlags.PRIVATE, null);
            stream.truncate(width * height * 4, null);
            return stream;
        });
        this._signal = GioUnix.OutputStream.new(1, false);
    }

    write(pixels) {
        this._roundCorners(pixels);
        const stream = this._streams[this._slot];
        stream.seek(0, GLib.SeekType.SET, null);
        stream.output_stream.write_all(pixels, null);
        this._signal.write_all(new Uint8Array([this._slot]), null);
        this._slot = (this._slot + 1) % this._streams.length;
        if (++this._count % FRAMES_PER_COLLECTION === 0)
            System.gc();
    }

    // The shell shows the pixels as they are, so make the corners transparent.
    _roundCorners(pixels) {
        const radius = Math.min(options.radius, width / 2, height / 2);
        for (let y = 0; y < radius; y++) {
            for (let x = 0; x < radius; x++) {
                const distance = Math.hypot(radius - x - 0.5, radius - y - 0.5);
                const cover = Math.min(1, Math.max(0, radius - distance + 0.5));
                // The rest of the row is inside.
                if (cover === 1)
                    break;
                for (const row of [y, height - 1 - y]) {
                    for (const column of [x, width - 1 - x]) {
                        const start = (row * width + column) * 4;
                        for (let i = start; i < start + 4; i++)
                            pixels[i] *= cover;
                    }
                }
            }
        }
    }
}

function playAnimation() {
    const animation = GdkPixbuf.PixbufAnimation.new_from_file(source);
    if (animation.is_static_image()) {
        System.exit(0);
    }
    const writer = new FrameWriter();
    const scale = Math.max(
        width / animation.get_width(), height / animation.get_height()
    );
    let position = animation.get_iter(null);
    let timeoutId = 0;

    const showFrame = () => {
        const frame = position.get_pixbuf();
        const scaled = GdkPixbuf.Pixbuf.new(
            GdkPixbuf.Colorspace.RGB, true, 8, width, height
        );
        frame.scale(
            scaled, 0, 0, width, height,
            (width - frame.width * scale) / 2, (height - frame.height * scale) / 2,
            scale, scale, GdkPixbuf.InterpType.BILINEAR
        );
        const pixels = new Uint8Array(scaled.read_pixel_bytes().toArray());
        if (frame.has_alpha) {
            for (let i = 0; i < pixels.length; i += 4) {
                const alpha = pixels[i + 3];
                if (alpha < 255) {
                    pixels[i] = pixels[i] * alpha / 255;
                    pixels[i + 1] = pixels[i + 1] * alpha / 255;
                    pixels[i + 2] = pixels[i + 2] * alpha / 255;
                }
            }
        }
        writer.write(pixels);
    };
    const step = () => {
        showFrame();
        const delay = position.get_delay_time();
        timeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, Math.max(MIN_FRAME_MS, delay < 0 ? 1000 : delay), () => {
                timeoutId = 0;
                // Some files ask to stop after a few rounds; keep them going.
                if (delay < 0)
                    position = animation.get_iter(null);
                else
                    position.advance(null);
                step();
                return GLib.SOURCE_REMOVE;
            }
        );
    };
    const applyOptions = () => {
        if (options.playing && !timeoutId) {
            step();
        } else if (!options.playing && timeoutId) {
            GLib.Source.remove(timeoutId);
            timeoutId = 0;
        }
    };
    applyOptions();
    return applyOptions;
}

async function playVideo() {
    const { default: Gst } = await import('gi://Gst?version=1.0');
    const { createVideoPlayer, getPixels } = await import('./video.js');
    const writer = new FrameWriter();
    const { player, sink } = createVideoPlayer(
        Gio.File.new_for_path(source).get_uri(), width, height, MAX_RATE, options.sound
    );
    if (options.sound) {
        // Keep the pitch at other speeds.
        const filter = Gst.ElementFactory.make('scaletempo', null);
        if (filter)
            player.audio_filter = filter;
    }
    stopPlaying = () => player.set_state(Gst.State.NULL);
    let speed = 1;
    let opened = false;
    let timerId = 0;
    let writtenAt = 0;

    const seek = position => {
        player.seek(
            speed, Gst.Format.TIME, Gst.SeekFlags.FLUSH | Gst.SeekFlags.ACCURATE,
            Gst.SeekType.SET, position, Gst.SeekType.NONE, 0
        );
    };
    const showPicture = () => {
        // Faster playback would give more pictures than needed.
        const time = GLib.get_monotonic_time();
        if (time - writtenAt < 800000 / MAX_RATE)
            return GLib.SOURCE_CONTINUE;
        const pixels = getPixels(sink.emit('try-pull-sample', 0));
        if (pixels) {
            writtenAt = time;
            writer.write(pixels);
        }
        return GLib.SOURCE_CONTINUE;
    };
    const applyOptions = () => {
        // Seeking to change the speed only works once the video is open.
        if (!opened)
            return;
        // Loudness is perceived roughly cubed.
        player.volume = (options.volume / 100) ** 3;
        if (options.speed !== speed) {
            const [, position] = player.query_position(Gst.Format.TIME);
            speed = options.speed;
            seek(Math.max(0, position));
        }
        player.set_state(options.playing ? Gst.State.PLAYING : Gst.State.PAUSED);
        if (options.playing) {
            timerId ||= GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, 1000 / MAX_RATE / 4, showPicture
            );
        } else if (timerId) {
            GLib.Source.remove(timerId);
            timerId = 0;
        }
    };

    const bus = player.get_bus();
    bus.add_signal_watch();
    bus.connect('message::error', (_bus, message) => {
        const [error] = message.parse_error();
        printerr(`${source}: ${error.message}`);
        quit(1);
    });
    bus.connect('message::eos', () => {
        if (options.repeat)
            seek(0);
        else
            quit();
    });

    player.set_state(Gst.State.PAUSED);
    bus.connect('message::async-done', () => {
        if (opened)
            return;
        opened = true;
        applyOptions();
    });
    return applyOptions;
}

function readOptions(onChange) {
    const input = new Gio.DataInputStream({
        base_stream: GioUnix.InputStream.new(0, false),
    });
    const readLine = () => {
        input.read_line_async(GLib.PRIORITY_DEFAULT, null, (_input, result) => {
            const [line] = input.read_line_finish_utf8(result);
            // The shell is gone, or done with this file.
            if (line === null) {
                quit();
                return;
            }
            Object.assign(options, JSON.parse(line));
            onChange();
            readLine();
        });
    };
    readLine();
}

try {
    readOptions(isVideo(source) ? await playVideo() : playAnimation());
    if (exitCode === 0)
        loop.run();
} catch (error) {
    printerr(`${source}: ${error}`);
    exitCode = 1;
}
stopPlaying();
getSlotPaths(bufferPath).forEach(path => GLib.unlink(path));
System.exit(exitCode);
