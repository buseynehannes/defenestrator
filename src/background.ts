import {FirefoxWindowRepository} from "./adapters/FirefoxWindowRepository.js";
import {ConsoleLogger} from "./adapters/ConsoleLogger.js";
import {
    ConfigurationPrioritizedNamedWindowSpecificationsRepository
} from "./adapters/ConfigurationPrioritizedNamedWindowSpecificationsRepository.js";
import {SessionStorageNamedWindowsRepository} from "./adapters/SessionStorageNamedWindowsRepository.js";
import {UpdateTabService} from "./application/services/UpdateTabService.js";
import {RestoreNamedWindowsService} from "./application/services/RestoreNamedWindowsService.js";
import {HandleTabMovedService} from "./application/services/HandleTabMovedService.js";
import {HandleNewWindowCreatedService} from "./application/services/HandleNewWindowCreatedService.js";
import {HandleWindowSpecAssignedService} from "./application/services/HandleWindowSpecAssignedService.js";
import {CloseWindowService} from "./application/services/CloseWindowService.js";
import {GetCurrentWindowSpecService} from "./application/services/GetCurrentWindowSpecService.js";
import {ToggleCurrentWindowStickyService} from "./application/services/ToggleCurrentWindowStickyService.js";
import {createTab, createTabId} from "./domain/windows/Tab";

declare const browser: typeof import("webextension-polyfill");

// --- DEPENDENCY INJECTION / SETUP ---

const logger = new ConsoleLogger();
const windowRepository = new FirefoxWindowRepository(logger);
const prioritizedSpecsRepository = new ConfigurationPrioritizedNamedWindowSpecificationsRepository(logger);
const namedWindowsRepository = new SessionStorageNamedWindowsRepository(prioritizedSpecsRepository, logger);

const updateTabService = new UpdateTabService(namedWindowsRepository, windowRepository, logger);
const restoreNamedWindowsService = new RestoreNamedWindowsService(windowRepository, prioritizedSpecsRepository, namedWindowsRepository, logger);

const handleTabMovedService = new HandleTabMovedService(windowRepository, logger);
const handleNewWindowCreatedService = new HandleNewWindowCreatedService(windowRepository, logger);
const handleWindowSpecAssignedService = new HandleWindowSpecAssignedService(windowRepository, logger);
const closeWindowService = new CloseWindowService(namedWindowsRepository, logger);
const getCurrentWindowSpecService = new GetCurrentWindowSpecService(windowRepository, namedWindowsRepository, logger);
const toggleCurrentWindowStickyService = new ToggleCurrentWindowStickyService(windowRepository, namedWindowsRepository, prioritizedSpecsRepository, logger);

namedWindowsRepository.onEvent(event => {
    switch (event.type) {
        case 'TAB_MOVED':
            return handleTabMovedService.execute(event);
        case 'NEW_WINDOW_CREATED':
            return handleNewWindowCreatedService.execute(event);
        case 'WINDOW_SPEC_ASSIGNED':
            return handleWindowSpecAssignedService.execute(event);
    }
});

// --- STARTUP ---

async function retry<T>(fn: () => Promise<T>, attempts = 4, delayMs = 50): Promise<T> {
    for (let i = 0; i < attempts; i++) {
        try {
            return await fn();
        } catch (e) {
            if (i === attempts - 1) throw e;
            await new Promise(resolve => setTimeout(resolve, delayMs * 2 ** i));
        }
    }
    throw new Error('retry exhausted');
}

// Async mutex — ensures browser events are processed one at a time
let processingChain: Promise<unknown> = Promise.resolve();

function enqueue(fn: () => Promise<void>): void {
    processingChain = processingChain.then(fn).catch(() => {});
}

function enqueueAndReturn<T>(fn: () => Promise<T>): Promise<T> {
    const result = processingChain.then(() => fn());
    // Keep the chain moving even if this call rejects
    processingChain = result.catch(() => {});
    return result;
}

async function startup() {
    try {
        await restoreNamedWindowsService.execute();
    } catch (e) {
        logger.error('[STARTUP] Error during window restoration:', e);
    }
}

// Run on extension startup (Firefox restart or extension reload)
browser.runtime.onStartup.addListener(() => {
    enqueue(startup);
});

// Also run immediately when extension loads
enqueue(startup);

// --- BROWSER EVENT LISTENERS ---

// Listen for configuration changes from the options page (or a sticky toggle).
// Reconcile rather than wipe: windows keep their assignment when it is still valid, so
// toggling sticky or editing a rule doesn't reshuffle every window.
browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.defenestrator_config) {
        logger.log('[CONFIG] Configuration changed, reconciling windows...');
        enqueue(async () => {
            try {
                await restoreNamedWindowsService.execute({reconcile: true});
            } catch (e) {
                logger.error('[CONFIG] Error reconciling windows:', e);
            }
        });
    }
});

/**
 * Route a tab to the window it belongs in.
 *
 * Events are queued, so by the time this runs the tab may have navigated further, moved to
 * another window (possibly by us), or been closed. Always re-read the live tab instead of trusting
 * the data captured when the event fired.
 */
async function routeTab(tabId: number, context: string, fetchTab = () => browser.tabs.get(tabId)): Promise<void> {
    let tab;
    try {
        tab = await fetchTab();
    } catch {
        logger.log(`[TAB] ${context}: tab ${tabId} no longer exists, skipping`);
        return;
    }
    if (!tab.url || tab.url === "about:blank" || tab.windowId === undefined || tab.incognito) return;

    const firefoxWindow = await browser.windows.get(tab.windowId);
    if (firefoxWindow.type !== 'normal') {
        // Never pull tabs out of popups (OAuth/login flows, extension popups) or devtools windows
        return;
    }

    const window = await windowRepository.getWindow(tab.windowId);
    await updateTabService.execute(createTab(createTabId(tabId), tab.url), window.id);
}

function enqueueRouteTab(tabId: number, context: string, fetchTab?: () => ReturnType<typeof browser.tabs.get>): void {
    enqueue(async () => {
        try {
            await routeTab(tabId, context, fetchTab);
        } catch (e) {
            logger.error(`[TAB] Error handling ${context}:`, e);
        }
    });
}

// Handle tab updates - when URL changes
browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) enqueueRouteTab(tabId, 'tab update');
});

// Handle tab creation - new tabs
browser.tabs.onCreated.addListener((tab) => {
    if (tab.url && tab.url !== "about:blank" && tab.id !== undefined) enqueueRouteTab(tab.id, 'tab creation');
});

// Handle tab attached to a window (dragged into an existing window or out to a new one)
browser.tabs.onAttached.addListener((tabId) => {
    // Retrying fetching the tab because sometimes this triggers too soon.
    enqueueRouteTab(tabId, 'tab attach', () => retry(() => browser.tabs.get(tabId)));
});

// Handle window closes — clear the assignment so the spec can be re-used
browser.windows.onRemoved.addListener((firefoxWindowId) => {
    enqueue(async () => {
        try {
            const windowId = await windowRepository.resolveWindowId(firefoxWindowId);
            if (windowId) {
                await closeWindowService.execute(windowId);
            }
        } catch (e) {
            logger.error('[WINDOW] Error handling window close:', e);
        } finally {
            await windowRepository.forgetWindow(firefoxWindowId);
        }
    });
});

// --- POPUP MESSAGES ---

browser.runtime.onMessage.addListener((message: unknown) => {
    const msg = message as { type: string; windowId?: number };
    if (msg.type === 'GET_CURRENT_WINDOW_SPEC' && msg.windowId !== undefined) {
        return enqueueAndReturn(() => getCurrentWindowSpecService.execute(msg.windowId!));
    }
    if (msg.type === 'TOGGLE_STICKY' && msg.windowId !== undefined) {
        return enqueueAndReturn(() => toggleCurrentWindowStickyService.execute(msg.windowId!));
    }
    return undefined;
});

// --- KEYBOARD SHORTCUTS ---

browser.commands.onCommand.addListener((command) => {
    if (command === 'toggle-sticky') {
        enqueue(async () => {
            try {
                const win = await browser.windows.getCurrent();
                const spec = await toggleCurrentWindowStickyService.execute(win.id as number);
                if (spec) {
                    const message = spec.sticky
                        ? `"${spec.name}" is now sticky — tabs won't be moved out.`
                        : `"${spec.name}" is no longer sticky.`;
                    await browser.notifications.create({
                        type: 'basic',
                        iconUrl: 'icons/icon.svg',
                        title: 'Defenestrator',
                        message,
                    });
                }
            } catch (e) {
                logger.error('[COMMAND] Error toggling sticky:', e);
            }
        });
    }
});
