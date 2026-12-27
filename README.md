<div align="center">

<img src="icon.png" alt="" width="96" />

# Picture Desktop Widget Remake

**Your favourite pictures, GIFs and videos, in frames on your GNOME desktop.**

Pick a folder, place a frame, and see a new picture whenever you like.<br />
Add as many frames as you want, each with its own folder, size and shape.

<a href="https://extensions.gnome.org/extension/10608/picture-desktop-widget-remake/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/gnome-extensions_logo.svg" /><img src="docs/gnome-extensions_logo-dark.svg" alt="Get it on GNOME Extensions" height="130" /></picture></a>

<br />

<a href="https://buymeacoffee.com/MaximilianRosenbaum"><img src="docs/Buy-me-a-coffee.svg" alt="Buy Me a Coffee" height="48" /></a>

<sub>I build this in my free time, because I like to see my favourite pictures every day.<br />
If it brings a good memory to your desktop, a coffee keeps me going. Thank you!</sub>

<br />

<img src="docs/screenshot.png" alt="Three picture frames on an Ubuntu desktop, each with a soft highlight on its edge" width="1022" />

</div>

## Features

**Make it yours**
- As many frames as you like, each with its own image folder
- Move and resize frames right on the desktop, with an optional grid in five sizes to snap to
- Shape and rounded corners for every frame, with a live preview in the settings
- Untick the pictures in a folder that you don't want to see
- Two designs to choose from: only your picture, like in the rest of GNOME, or with a highlight. Its fine line lights up near your pointer, with a round glow on the picture. You can change each part of it for every frame.
- Hide a frame for a while without losing its settings

**Always something new**
- A new random picture as often as you choose, with a smooth fade
- Every picture has its turn before one is shown again
- The same picture never shows in two frames at once
- Pictures you add or remove are noticed automatically
- JPEG, PNG, WebP, BMP and SVG, and animated GIFs
- HEIC, AVIF, JPEG XL and TIFF, if your system can open them
- Videos such as MP4, WebM and MKV, with sound, volume, speed and what happens at the end

**Light on your computer**
- Pictures are prepared at the exact size of the frame, so they are sharp and use little memory
- Large photos and videos are handled in the background and don't freeze your desktop
- GIFs and videos pause while a window covers them, and the light stays off
- Everything stays on your computer

## New in version 50

- A new, calmer logo in silver and gold
- Bug reports, support and About moved to the title bar of the settings, and follow light and dark mode
- A short welcome guide with moving pictures, which you can skip or open again from **About**
- The heart in the settings shines when you get close
- Choose a design for your frames. New ones are plain, like the rest of GNOME. The frames you have keep their look.

## New in version 44

- Arrange the real frames on your desktop, with handles, an optional grid and a **Done** button
- Animated GIFs and videos
- See all pictures of a folder in the settings, and untick the ones you don't want
- Redesigned settings with a live preview of the frame
- A softer highlight on the edge, with a style, thickness and strength of your choice
- Show each picture for exactly as many seconds as you like
- Fixes the black frames on several GNOME versions

## Installation

Works with GNOME Shell 46 to 51.

The easiest way is [GNOME Extensions](https://extensions.gnome.org/extension/10608/picture-desktop-widget-remake/): open the page and turn on the switch.

<details>
<summary>Install from a file or from source</summary>

Download `picture-desktop-remake@ZeysMockingjay.Github.com.zip`, or build it yourself with `./build.sh`. Then run:

```sh
gnome-extensions install --force picture-desktop-remake@ZeysMockingjay.Github.com.zip
```

Log out and back in, then turn on **Picture Desktop Widget Remake** in the Extensions app.

</details>

## Getting started

1. Open the extension's settings and select **Add a frame**.
2. Select **Choose Folder** and pick a folder with pictures.
3. Select **Move and resize on the desktop**, drag the frame into place, and press **Done**.

Videos are played with GStreamer. If one only shows a still picture or an error, install the codecs for it, for example `gstreamer1.0-libav` on Ubuntu.

<details>
<summary>Where are the prepared pictures stored?</summary>

In `~/.cache/picture-desktop-widget-remake-*`. They are limited to 256 MB, removed after 30 days without use, and created again when needed. You can delete them at any time.

</details>

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/ZeysMockingjay/Picture-desktop-widget-remake/issues).

## Credits

Maintained by Maximilian Rosenbaum. Special thanks to Elias-Leander Ahlers.

Based on [Picture Desktop Widget](https://github.com/GaszokS/Picture-desktop-widget) by GaszokS.

## License

[GPL-2.0-or-later](LICENSE)
