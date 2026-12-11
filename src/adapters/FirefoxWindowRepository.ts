import type {WindowRepository} from "../application/ports/out/WindowRepository.js";
import type {Tab, TabId} from "../domain/windows/Tab";
import { createTab } from "../domain/windows/Tab";
import type {Logger} from "../application/ports/Logger.js";
import type {WindowId} from "../domain/WindowName";
import { generateWindowId } from "../domain/WindowName";
import type { Window } from "../domain/windows/Window";
import { createWindow } from "../domain/windows/Window";
import type { Theme } from "../domain/specifications/NamedWindowSpecification.js";

declare const browser: typeof import("webextension-polyfill");

const WINDOW_ID_MAP_KEY = "defenestrator_firefox_window_id_map";

/**
 * Firefox adapter for WindowRepository
 * Handles actual Firefox window operations (create, focus, close, visual properties)
 * Maps Firefox numeric window IDs to domain UUIDs internally
 */
export class FirefoxWindowRepository implements WindowRepository {
    // Cache mapping Firefox numeric IDs to our UUID-based WindowIds
    private windowIdMap = new Map<number, WindowId>();
    private mapLoaded = false;

    constructor(private readonly logger: Logger) {}

    private getFirefoxId(windowId: WindowId): number | undefined {
        for (const [firefoxId, wId] of this.windowIdMap) {
            if (wId === windowId) return firefoxId;
        }
        return undefined;
    }

    private async ensureMapLoaded(): Promise<void> {
        if (this.mapLoaded) return;
        const result = await browser.storage.session.get(WINDOW_ID_MAP_KEY);
        const raw = result[WINDOW_ID_MAP_KEY] as Record<string, string> | undefined;
        if (raw) {
            for (const [firefoxId, windowId] of Object.entries(raw)) {
                this.windowIdMap.set(Number(firefoxId), windowId as WindowId);
            }
        }
        this.mapLoaded = true;
    }

    private async persistMap(): Promise<void> {
        const raw: Record<string, string> = {};
        for (const [firefoxId, windowId] of this.windowIdMap) {
            raw[String(firefoxId)] = windowId;
        }
        await browser.storage.session.set({ [WINDOW_ID_MAP_KEY]: raw });
    }

    async getAllWindows(): Promise<Window[]> {
        await this.ensureMapLoaded();
        // Only regular browser windows: popups (OAuth, extension popups) and devtools are never managed
        const windows = await browser.windows.getAll({windowTypes: ['normal']});
        return Promise.all(
            windows.map(window => this.getWindow(window.id as number))
        );
    }

    async getLiveWindowIds(): Promise<Set<WindowId>> {
        await this.ensureMapLoaded();
        const windows = await browser.windows.getAll({});
        const live = new Set<WindowId>();
        for (const window of windows) {
            const windowId = this.windowIdMap.get(window.id as number);
            if (windowId) live.add(windowId);
        }
        return live;
    }

    async getWindow(firefoxWindowId: number): Promise<Window> {
        await this.ensureMapLoaded();
        let windowId = this.windowIdMap.get(firefoxWindowId);
        if (!windowId) {
            windowId = generateWindowId();
            this.windowIdMap.set(firefoxWindowId, windowId);
            await this.persistMap();
        }

        this.logger.log(`[WINDOW] Fetching window ${windowId} (Firefox ID: ${firefoxWindowId}) with its tabs...`);
        const tabs = await browser.tabs.query({windowId: firefoxWindowId});
        const tabObjects = tabs.map(tab =>
            createTab(tab.id as TabId, tab.url ?? "")
        );
        return createWindow(windowId, tabObjects);
    }

    async getWindowByDomainId(windowId: WindowId): Promise<Window | null> {
        await this.ensureMapLoaded();
        const firefoxId = this.getFirefoxId(windowId);
        if (firefoxId === undefined) return null;
        return this.getWindow(firefoxId);
    }

    async openWindow(windowId: WindowId, tab: Tab, titlePrefix: string): Promise<void> {
        await this.ensureMapLoaded();
        this.logger.log(`[WINDOW] Opening new window for domain ID ${windowId}, moving tab ${tab.id} into it`);
        // Creating the window *around* the tab avoids a throwaway new-tab page, and setting the
        // title preface at creation means window managers (AeroSpace) see the final title right away.
        const newWindow = await browser.windows.create({ tabId: tab.id, titlePreface: titlePrefix, focused: true });
        const firefoxId = newWindow.id as number;
        this.windowIdMap.set(firefoxId, windowId);
        await this.persistMap();
    }

    async setTheme(windowId: WindowId, theme: Theme | undefined): Promise<void> {
        await this.ensureMapLoaded();
        const firefoxId = this.getFirefoxId(windowId);
        if (firefoxId === undefined) {
            this.logger.error(`[WINDOW] Cannot set theme: unknown windowId ${windowId}`);
            return;
        }
        if (!theme) {
            this.logger.log(`[WINDOW] Resetting theme for window ${windowId} (Firefox ID: ${firefoxId})`);
            await browser.theme.reset(firefoxId);
            return;
        }
        this.logger.log(`[WINDOW] Setting theme for window ${windowId} (Firefox ID: ${firefoxId})`);
        const colors: Record<string, string> = {};
        if (theme.accentColor)      colors['toolbar']            = theme.accentColor;
        if (theme.textColor)        colors['toolbar_text']       = theme.textColor;
        if (theme.frameColor)       colors['frame']              = theme.frameColor;
        if (theme.tabBackgroundText) colors['tab_background_text'] = theme.tabBackgroundText;
        await browser.theme.update(firefoxId, { colors });
    }

    async setTitlePrefix(windowId: WindowId, prefix: string): Promise<void> {
        await this.ensureMapLoaded();
        const firefoxId = this.getFirefoxId(windowId);
        if (firefoxId === undefined) {
            this.logger.error(`[WINDOW] Cannot set title prefix: unknown windowId ${windowId}`);
            return;
        }
        this.logger.log(`[WINDOW] Setting title prefix "${prefix}" for window ${windowId} (Firefox ID: ${firefoxId})`);
        await browser.windows.update(firefoxId, { titlePreface: prefix });
    }

    async moveTab(tab: Tab, toWindowId: WindowId): Promise<void> {
        await this.ensureMapLoaded();
        const firefoxId = this.getFirefoxId(toWindowId);
        if (firefoxId === undefined) {
            this.logger.error(`[WINDOW] Cannot move tab: unknown windowId ${toWindowId}`);
            return;
        }
        this.logger.log(`[TAB] Moving tab ${tab.id} to window ${toWindowId} (Firefox ID: ${firefoxId})`);
        const movedTabs = await browser.tabs.move(tab.id, { windowId: firefoxId, index: -1 });
        const movedTab = Array.isArray(movedTabs) ? movedTabs[0] : movedTabs;
        if (movedTab?.id !== undefined) {
            await browser.tabs.update(movedTab.id, { active: true });
        }
        await browser.windows.update(firefoxId, { focused: true, drawAttention: true });
    }

    async closeWindow(windowId: WindowId): Promise<void> {
        await this.ensureMapLoaded();
        const firefoxId = this.getFirefoxId(windowId);
        if (firefoxId === undefined) {
            this.logger.error(`[WINDOW] Cannot close window: unknown windowId ${windowId}`);
            return;
        }
        this.logger.log(`[WINDOW] Closing window ${windowId} (Firefox ID: ${firefoxId})`);
        try {
            await browser.windows.remove(firefoxId);
        } catch (e) {
            this.logger.log(`[WINDOW] Window ${windowId} (Firefox ID: ${firefoxId}) was already closed, ignoring`);
        }
        // Deliberately keep the mapping: the windows.onRemoved handler still needs to resolve this
        // window to clear its spec assignment, and calls forgetWindow() afterwards.
    }

    async resolveWindowId(firefoxWindowId: number): Promise<WindowId | null> {
        await this.ensureMapLoaded();
        return this.windowIdMap.get(firefoxWindowId) ?? null;
    }

    async forgetWindow(firefoxWindowId: number): Promise<void> {
        await this.ensureMapLoaded();
        if (this.windowIdMap.delete(firefoxWindowId)) {
            await this.persistMap();
        }
    }
}

