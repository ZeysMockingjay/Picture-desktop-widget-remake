// Saved settings of the image frames, shared by the extension and preferences.

// [default, minimum, maximum]
const NUMBERS = {
    widgetSize: [200, 20, 4000],
    widgetPositionX: [100, 0, 100000],
    widgetPositionY: [100, 0, 100000],
    widgetAspectRatio: [1, 0.1, 10],
    widgetTimeout: [60, 5, 86400],
    fadeDuration: [700, 0, 3000],
    widgetCornerRadius: [20, 0, 100],
    videoVolume: [50, 0, 100],
    videoSpeed: [1, 0.25, 4],
};

/** Lowest and highest value of each number. */
export const LIMITS = Object.fromEntries(
    Object.entries(NUMBERS).map(([key, [, min, max]]) => [key, [min, max]])
);

/** Fill in defaults, clamp numbers and drop anything that isn't a setting. */
export function createProfile(saved = {}) {
    const profile = {
        id: saved.id || `profile-${Math.random().toString(36).slice(2, 10)}`,
        name: saved.name || '',
        imagePath: saved.imagePath || '',
        visible: saved.visible !== false,
        // The light near the pointer, and a fine line on the edge.
        highlight: saved.highlight !== false,
        outline: saved.outline !== false,
        // Files in the folder that are not shown.
        excluded: Array.isArray(saved.excluded)
            ? saved.excluded.filter(name => typeof name === 'string')
            : [],
        videoSound: saved.videoSound === true,
        // Whether a video plays again, or gives way to the next picture.
        videoRepeat: saved.videoRepeat !== false,
        videoPauseCovered: saved.videoPauseCovered !== false,
    };
    for (const [key, [fallback, min, max]] of Object.entries(NUMBERS)) {
        const value = Number(saved[key] ?? fallback);
        profile[key] = Number.isFinite(value)
            ? Math.min(max, Math.max(min, value))
            : fallback;
    }
    return profile;
}

export function loadProfiles(settings) {
    try {
        return JSON.parse(settings.get_string('widget-profiles'))
            .map(saved => createProfile(saved));
    } catch (error) {
        console.warn(`Unable to read image frame settings: ${error}`);
        return [];
    }
}

export function saveProfiles(settings, profiles) {
    const serialized = JSON.stringify(profiles);
    if (settings.get_string('widget-profiles') !== serialized)
        settings.set_string('widget-profiles', serialized);
}

/** Frame width, height and corner radius, in whole pixels to keep edges sharp. */
export function getGeometry(profile) {
    const ratio = Math.sqrt(profile.widgetAspectRatio);
    const width = Math.round(profile.widgetSize * ratio);
    const height = Math.round(profile.widgetSize / ratio);
    const radius = Math.round(
        profile.widgetCornerRadius / 100 * Math.min(width, height) / 2
    );
    return { width, height, radius };
}
