# Picture Desktop Widget Remake

**Version 40.1**

A GNOME Shell extension that places customizable image frames on your desktop. Each frame can use its own image folder, layout, and refresh interval.

<p align="center">
  <img width="1022" alt="Picture Desktop Widget Remake preferences" src="https://github.com/user-attachments/assets/1685aaba-2034-4da2-ab9c-29aabed64791" />
</p>

## Features

- Create and arrange multiple independent desktop image frames.
- Choose a separate image folder for each frame.
- Customize frame size, aspect ratio, screen position, and corner radius.
- Hide and show frames with a 0.5-second fade, or delete frames you no longer need.
- Select a refresh interval and configure image-transition duration.
- Prevent the same image file from appearing in multiple visible frames at once.
- Stagger startup work and scan folders asynchronously to help keep GNOME Shell responsive.
- Cache folder indexes and frame-sized image renditions for faster subsequent loads.
- Support JPEG, PNG, GIF, BMP, WebP, and SVG images.
- Preview image folders in the preferences dashboard.
- View the project logo, version, maintainer details, and links in the About dialog.

## Requirements

- GNOME Shell 46–51 (see [metadata.json](./metadata.json)).

## Installation

Install from [GNOME Extensions](https://extensions.gnome.org/extension/10608/picture-desktop-widget-remake/).

To install a downloaded release archive from a terminal:

```sh
gnome-extensions install --force picture-desktop-remake@ZeysMockingjay.Github.com.zip
```

If the extension does not appear immediately, log out and back in, then enable **Picture Desktop Widget Remake** in GNOME Extensions.

## Usage

Open the extension’s preferences to add image frames. Choose a folder and adjust each frame’s layout and refresh settings. Use **Hidden on Desktop** to fade a frame out without removing its settings.

Frame-sized image renditions and folder indexes are stored in the user cache directory. They can be regenerated automatically if missing.

## About

Maintained by Maximilian Rosenbaum. Based on the original Picture Desktop Widget by GaszokS.

## Support

[Buy Me a Coffee](https://buymeacoffee.com/MaximilianRosenbaum)

## Contributing

Report issues or suggest improvements in the [GitHub issue tracker](https://github.com/ZeysMockingjay/Picture-desktop-widget-remake/issues).
