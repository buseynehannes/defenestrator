import type { WindowId } from "../../../domain/WindowName";
import type { Window } from "../../../domain/windows/Window";
import type { Tab } from "../../../domain/windows/Tab";
import type { Theme } from "../../../domain/specifications/NamedWindowSpecification";

/**
 * WindowRepository output port
 * Handles interactions with the actual Firefox windows
 * Manages window-level operations (fetch, create, focus, close, apply visual properties)
 */
export interface WindowRepository {
    /**
     * Get all browser windows
     */
    getAllWindows(): Promise<Window[]>;

    /**
     * Get a specific window by its Firefox ID
     */
    getWindow(firefoxWindowId: number): Promise<Window>;

    /**
     * Get a window by its domain WindowId
     */
    getWindowByDomainId(windowId: WindowId): Promise<Window | null>;

    /**
     * Get the domain WindowIds of every tracked window that is still open.
     */
    getLiveWindowIds(): Promise<Set<WindowId>>;

    /**
     * Open a new browser window containing the given tab, registered under the given WindowId.
     * The title prefix is applied at creation time so window managers see it immediately.
     */
    openWindow(windowId: WindowId, tab: Tab, titlePrefix: string): Promise<void>;

    /**
     * Apply a theme (toolbar colors) to a window, or reset it to the browser theme when undefined
     */
    setTheme(windowId: WindowId, theme: Theme | undefined): Promise<void>;

    /**
     * Set the title prefix shown in the window title bar
     */
    setTitlePrefix(windowId: WindowId, prefix: string): Promise<void>;

    /**
     * Move a tab to a different window
     */
    moveTab(tab: Tab, toWindowId: WindowId): Promise<void>;

    /**
     * Close a browser window
     */
    closeWindow(windowId: WindowId): Promise<void>;

    /**
     * Resolve a Firefox numeric window ID to its domain WindowId.
     * Returns null if the window is not tracked.
     */
    resolveWindowId(firefoxWindowId: number): Promise<WindowId | null>;

    /**
     * Stop tracking a Firefox window (call after it has been closed and its assignment cleared).
     */
    forgetWindow(firefoxWindowId: number): Promise<void>;
}

