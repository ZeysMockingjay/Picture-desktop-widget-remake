// Shared by the extension, which offers this, and the preferences, which ask.
export const PREFS_PATH = '/org/gnome/Shell/Extensions/PictureDesktopWidget';
export const PREFS_INTERFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.PictureDesktopWidget">
    <method name="GetPointer">
      <arg type="u" direction="in" name="pid"/>
      <arg type="s" direction="in" name="title"/>
      <arg type="d" direction="out" name="x"/>
      <arg type="d" direction="out" name="y"/>
    </method>
    <method name="GetMonitors">
      <arg type="a(iiii)" direction="out" name="monitors"/>
    </method>
    <method name="StartEditing">
      <arg type="u" direction="in" name="pid"/>
      <arg type="s" direction="in" name="title"/>
      <arg type="s" direction="in" name="frameId"/>
    </method>
  </interface>
</node>`;
