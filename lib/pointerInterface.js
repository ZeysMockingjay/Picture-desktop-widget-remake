// Shared by the extension, which offers this, and the preferences, which ask.
export const POINTER_PATH = '/org/gnome/Shell/Extensions/PictureDesktopWidget';
export const POINTER_INTERFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.PictureDesktopWidget">
    <method name="GetPointer">
      <arg type="u" direction="in" name="pid"/>
      <arg type="s" direction="in" name="title"/>
      <arg type="d" direction="out" name="x"/>
      <arg type="d" direction="out" name="y"/>
    </method>
  </interface>
</node>`;
