/**
 * NamedWindows aggregate root
 * Maps WindowIds (UUIDs) to their WindowName (specification name)
 * Each specification maps to at most one WindowId (the stable identifier for that named window)
 *
 * This aggregate encapsulates the logic for managing window-to-specification assignments
 * and handles tab movement between windows.
 * Tracks domain events internally for later processing.
 */

import type {Window} from "./windows/Window";
import {createWindow} from "./windows/Window";
import type {Tab} from "./windows/Tab";
import type {WindowId, WindowName} from "./WindowName";
import {generateWindowId} from "./WindowName";
import type {NamedWindowSpecification} from "./specifications/NamedWindowSpecification";
import type {PrioritizedNamedWindowSpecifications} from "./specifications/PrioritizedNamedWindowSpecifications";
import type {TabMovedEvent} from "./events/TabMovedEvent";
import {createTabMovedEvent} from "./events/TabMovedEvent";
import type {NewWindowCreatedEvent} from "./events/NewWindowCreatedEvent";
import {createNewWindowCreatedEvent} from "./events/NewWindowCreatedEvent";
import type {WindowSpecAssignedEvent} from "./events/WindowSpecAssignedEvent";
import {createWindowSpecAssignedEvent} from "./events/WindowSpecAssignedEvent";

type DomainEvent = TabMovedEvent | NewWindowCreatedEvent | WindowSpecAssignedEvent;

export interface NamedWindows {
    /**
     * Get all specifications in this aggregate
     */
    getSpecifications(): readonly NamedWindowSpecification[];

    /**
     * Get the WindowId for a given specification
     * Returns null if no window is assigned to this specification
     */
    getWindowId(spec: NamedWindowSpecification): WindowId | null;

    /**
     * Check if a specification has an assigned window
     */
    hasWindow(spec: NamedWindowSpecification): boolean;

    /**
     * Get all domain events that have been raised in this aggregate
     * Events are cleared when getAndClearEvents is called
     */
    getEvents(): readonly DomainEvent[];

    /**
     * Get all domain events and clear the event list
     * Call this before persisting the aggregate to ensure events are handled
     */
    getAndClearEvents(): DomainEvent[];

    /**
     * Update a tab's window assignment
     * Note: This method updates the mapping but doesn't access the actual Window object
     * Window mutations are handled by the caller using the WindowRepository
     *
     * @param tab The tab to update
     * @param currentWindowId The WindowId of the window where the tab currently is
     * @param options.checkGlobalIgnoredUrls Whether to skip tabs matched by globalIgnoredUrls (default: true)
     * @throws Error if no specification accepts the tab
     */
    updateTab(tab: Tab, currentWindowId: WindowId, options?: { checkGlobalIgnoredUrls?: boolean }): NamedWindows;

    /**
     * Move a tab from one window to another
     * Emits a TabMovedEvent that can be retrieved with getEvents()
     * If the target specification doesn't have a window, creates one and emits NewWindowCreatedEvent
     *
     * @param tab The tab to move
     * @param fromWindowId The WindowId of the source window
     * @param targetSpec The target specification to move the tab to
     * @returns The updated aggregate with the event(s) tracked internally
     */
    moveTab(tab: Tab, fromWindowId: WindowId, targetSpec: NamedWindowSpecification): NamedWindows;

    /**
     * Clear the window assignment for the given WindowId (e.g. when the browser window is closed).
     * If the windowId is not tracked, returns this unchanged.
     *
     * @param windowId The WindowId of the closed window
     * @returns The updated aggregate with the assignment cleared
     */
    clearWindow(windowId: WindowId): NamedWindows;

    /**
     * Drop every assignment whose window is not in the given set of live windows.
     * Self-heals the aggregate when a window-closed event was missed, so a spec never stays
     * bound to a window that no longer exists.
     */
    retainWindows(aliveWindowIds: ReadonlySet<WindowId>): NamedWindows;

    /**
     * The current WindowId -> WindowName assignments.
     */
    getAssignments(): ReadonlyMap<WindowId, WindowName>;
}

export function createNamedWindows(
    prioritizedSpecs: PrioritizedNamedWindowSpecifications,
    windowIdMap: ReadonlyMap<WindowId, WindowName> = new Map(),
    emitAssignedEvents: boolean = false,
    additionalEvents: DomainEvent[] = []
): NamedWindows {
    const specs = Array.from(prioritizedSpecs.specifications);

    // Constraint 1: every WindowId in the map must resolve to a known specification
    for (const [windowId, windowName] of windowIdMap) {
        if (!prioritizedSpecs.getSpecificationByName(windowName)) {
            throw new Error(`Window ${windowId} maps to unknown specification "${windowName}"`);
        }
    }

    // Constraint 2: every specification has at most one window mapped to it
    const seenNames = new Set<WindowName>();
    for (const windowName of windowIdMap.values()) {
        if (seenNames.has(windowName)) {
            throw new Error(`Specification "${windowName}" is mapped to more than one window`);
        }
        seenNames.add(windowName);
    }

    // Generate WindowSpecAssignedEvents for each assigned window only when requested
    const pendingEvents: DomainEvent[] = [];
    if (emitAssignedEvents) {
        for (const [windowId, windowName] of windowIdMap) {
            const spec = prioritizedSpecs.getSpecificationByName(windowName);
            if (spec) {
                pendingEvents.push(createWindowSpecAssignedEvent(windowId, spec));
            }
        }
    }
    pendingEvents.push(...additionalEvents);

    function getWindowIdForSpec(spec: NamedWindowSpecification): WindowId | null {
        for (const [wId, wName] of windowIdMap) {
            if (wName === spec.name) return wId;
        }
        return null;
    }

    function getSpecForWindowId(windowId: WindowId): NamedWindowSpecification | null {
        const name = windowIdMap.get(windowId);
        if (!name) return null;
        return prioritizedSpecs.getSpecificationByName(name);
    }

    function findSpecificationForTab(tab: Tab): NamedWindowSpecification | null {
        for (const spec of specs) {
            if (spec.shouldAcceptTab(tab)) return spec;
        }
        return null;
    }

    return {
        getSpecifications(): readonly NamedWindowSpecification[] {
            return specs;
        },

        getWindowId(spec: NamedWindowSpecification): WindowId | null {
            return getWindowIdForSpec(spec);
        },

        hasWindow(spec: NamedWindowSpecification): boolean {
            return getWindowIdForSpec(spec) !== null;
        },

        getEvents(): readonly DomainEvent[] {
            return [...pendingEvents];
        },

        getAndClearEvents(): DomainEvent[] {
            const events = [...pendingEvents];
            pendingEvents.length = 0;
            return events;
        },

        updateTab(tab: Tab, currentWindowId: WindowId, options?: { checkGlobalIgnoredUrls?: boolean }): NamedWindows {
            if ((options?.checkGlobalIgnoredUrls ?? true) && prioritizedSpecs.globalIgnoredUrls.isIgnored(tab)) {
                return this;
            }

            const currentSpec = getSpecForWindowId(currentWindowId);

            if (currentSpec && currentSpec.shouldKeepTab(tab)) {
                return this;
            }

            const targetSpec = findSpecificationForTab(tab);
            if (!targetSpec) {
                throw new Error(`No specification accepts tab ${tab.id}`);
            }

            if (currentSpec !== targetSpec) {
                return this.moveTab(tab, currentWindowId, targetSpec);
            }

            // Assign the current window to the target spec
            const newMap = new Map(windowIdMap);
            newMap.set(currentWindowId, targetSpec.name);
            return createNamedWindows(prioritizedSpecs, newMap, false, [...pendingEvents]);
        },

        moveTab(tab: Tab, fromWindowId: WindowId, targetSpec: NamedWindowSpecification): NamedWindows {
            let targetWindowId = getWindowIdForSpec(targetSpec);
            const isNewWindow = !targetWindowId;

            if (!targetWindowId) {
                targetWindowId = generateWindowId();
            }

            const newMap = new Map(windowIdMap);
            newMap.set(targetWindowId, targetSpec.name);

            const newEvent: DomainEvent = isNewWindow
                ? createNewWindowCreatedEvent(targetWindowId, tab, targetSpec)
                : createTabMovedEvent(tab, fromWindowId, targetWindowId);

            return createNamedWindows(prioritizedSpecs, newMap, false, [...pendingEvents, newEvent]);
        },

        clearWindow(windowId: WindowId): NamedWindows {
            if (!windowIdMap.has(windowId)) {
                return this;
            }
            const newMap = new Map(windowIdMap);
            newMap.delete(windowId);
            return createNamedWindows(prioritizedSpecs, newMap, false, [...pendingEvents]);
        },

        retainWindows(aliveWindowIds: ReadonlySet<WindowId>): NamedWindows {
            const newMap = new Map([...windowIdMap].filter(([wId]) => aliveWindowIds.has(wId)));
            if (newMap.size === windowIdMap.size) {
                return this;
            }
            return createNamedWindows(prioritizedSpecs, newMap, false, [...pendingEvents]);
        },

        getAssignments(): ReadonlyMap<WindowId, WindowName> {
            return new Map(windowIdMap);
        }
    };
}

/**
 * Factory method to create a NamedWindows aggregate by classifying windows against specifications
 * Each specification is matched to at most one window in priority order
 * Assigns a WindowId (UUID) early to enable domain events
 * Processes all tabs from unclassified windows to ensure they are assigned to specifications
 *
 * Globally ignored tabs (new tab pages, about:, extension pages, ...) are left out of the
 * classification: they neither prevent a window from matching a spec, nor get moved around.
 *
 * @param prioritizedSpecs The prioritized set of window specifications
 * @param windows The windows to classify
 * @param existingAssignments Assignments to keep (e.g. from before a configuration change). Entries for
 *                            windows not in `windows`, or for specs that no longer exist, are dropped.
 * @returns A NamedWindows aggregate with windows assigned to their matching specifications
 */
export function nameWindows(
    prioritizedSpecs: PrioritizedNamedWindowSpecifications,
    windows: readonly Window[],
    existingAssignments: ReadonlyMap<WindowId, WindowName> = new Map()
): NamedWindows {
    const windowIdMap = new Map<WindowId, WindowName>();
    const unclassifiedWindows = new Set(windows);
    const assignedNames = new Set<WindowName>();

    // Keep existing assignments for windows and specs that still exist
    for (const window of windows) {
        const name = existingAssignments.get(window.id);
        if (!name || assignedNames.has(name) || !prioritizedSpecs.getSpecificationByName(name)) continue;
        windowIdMap.set(window.id, name);
        assignedNames.add(name);
        unclassifiedWindows.delete(window);
    }

    const isIgnored = (tab: Tab) => prioritizedSpecs.globalIgnoredUrls.isIgnored(tab);

    // Classify the remaining windows by specification, leaving globally ignored tabs out
    for (const spec of prioritizedSpecs.specifications) {
        if (assignedNames.has(spec.name)) continue;
        for (const window of unclassifiedWindows) {
            const relevantTabs = window.tabs.filter(tab => !isIgnored(tab));
            // A window with only ignored tabs carries no signal, so only the default spec may claim it
            if (relevantTabs.length === 0 && !spec.isDefault) continue;
            if (spec.isSatisfiedByWindow(createWindow(window.id, relevantTabs))) {
                windowIdMap.set(window.id, spec.name);
                assignedNames.add(spec.name);
                unclassifiedWindows.delete(window);
                break;
            }
        }
    }

    // Create the initial aggregate with classified windows, emitting WindowSpecAssignedEvents
    let namedWindows = createNamedWindows(prioritizedSpecs, windowIdMap, true);

    // Route the non-ignored tabs of unclassified windows
    for (const window of unclassifiedWindows) {
        for (const tab of window.tabs) {
            namedWindows = namedWindows.updateTab(tab, window.id);
        }
    }

    return namedWindows;
}