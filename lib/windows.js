/** Whether a window hides all of a rectangle on the desktop. */
export function isCovered({ x, y, width, height }) {
    const workspace = global.workspace_manager.get_active_workspace();
    return global.get_window_actors().some(({ meta_window: window }) => {
        // Such as the window of desktop icons.
        if (!window || window.minimized || window.skip_taskbar ||
            !window.located_on_workspace(workspace))
            return false;
        const frame = window.get_frame_rect();
        return frame.x <= x && frame.y <= y &&
            frame.x + frame.width >= x + width && frame.y + frame.height >= y + height;
    });
}
