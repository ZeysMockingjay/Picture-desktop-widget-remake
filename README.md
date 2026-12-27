<div align="center">

<img src="icon.png" alt="" width="96" />

# Picture Desktop Widget Remake

**Your favourite pictures, GIFs and videos, in frames on your GNOME desktop.**<br />
Add as many as you like, and put them wherever you want.

<sub>Based on <a href="https://github.com/GaszokS/Picture-desktop-widget">Picture Desktop Widget</a> by GaszokS</sub>

<img src="docs/frames.webp" alt="A new frame is added in the settings, made larger and moved on the desktop, and a light on its edge follows the pointer" width="760" />

<sub>Shown with the Highlight look and its light turned up. New frames are plain by default.</sub>

<br />

<a href="https://extensions.gnome.org/extension/10608/picture-desktop-widget-remake/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/gnome-extensions_logo.svg" /><img src="docs/gnome-extensions_logo-dark.svg" alt="Get it on GNOME Extensions" height="130" /></picture></a>

<a href="https://buymeacoffee.com/MaximilianRosenbaum"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/coffee-dark.svg" /><img src="docs/coffee-light.svg" alt="Buy me a coffee" height="48" /></picture></a>

<sub>I build this in my free time. If it brings a good memory to your desktop, a coffee keeps me going.</sub>

</div>

## Features

- As many frames as you like, each with its own folder, size and shape
- Move and resize them right on the desktop, with an optional grid
- A new picture as often as you choose, and none in two frames at once
- Pictures, animated GIFs, and videos with sound and speed
- Only the picture, or with a fine line that lights up near your pointer
- Sharp pictures that use little memory, and videos that pause behind windows
- Everything stays on your computer

<details>
<summary>New in version 50</summary>

- A new, calmer logo in silver and gold
- Pictures no longer go dark for a moment after you resize a frame
- Bug reports, support and About moved to the title bar of the settings, and follow light and dark mode
- A short welcome guide with moving pictures, which you can skip or open again from **About**
- The heart in the settings shines when you get close
- Choose a design for your frames. New ones are plain, like the rest of GNOME. The frames you have keep their look.

</details>

## Installation

For GNOME Shell 46 to 51. The easiest way is [GNOME Extensions](https://extensions.gnome.org/extension/10608/picture-desktop-widget-remake/): open the page and turn on the switch.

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

If a video only shows a still picture or an error, install the codecs for it, for example `gstreamer1.0-libav` on Ubuntu.

<details>
<summary>Where are the prepared pictures stored?</summary>

In `~/.cache/picture-desktop-widget-remake-*`. They are limited to 256 MB, removed after 30 days without use, and created again when needed. You can delete them at any time.

</details>

## Credits

Made by Maximilian Rosenbaum, and based on **[Picture Desktop Widget](https://github.com/GaszokS/Picture-desktop-widget)** by GaszokS. Special thanks to Elias-Leander Ahlers.

Found a bug or have an idea? Please [tell me here](https://github.com/ZeysMockingjay/Picture-desktop-widget-remake/issues).

[GPL-2.0-or-later](LICENSE)
