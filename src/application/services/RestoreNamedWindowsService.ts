/**
 * RestoreNamedWindowsService application service
 * Implements RestoreNamedWindowsUseCase to restore window specifications after startup by analyzing window content
 */

import type { WindowRepository } from "../ports/out/WindowRepository";
import type { PrioritizedNamedWindowSpecificationsRepository } from "../ports/out/PrioritizedNamedWindowSpecificationsRepository";
import type { NamedWindowsRepository } from "../ports/out/NamedWindowsRepository";
import type { Logger } from "../ports/Logger";
import type { RestoreNamedWindowsUseCase } from "../ports/in/RestoreNamedWindowsUseCase";
import { nameWindows } from "../../domain/NamedWindows";

export class RestoreNamedWindowsService implements RestoreNamedWindowsUseCase {
    constructor(
        private readonly windowRepository: WindowRepository,
        private readonly prioritizedSpecsRepository: PrioritizedNamedWindowSpecificationsRepository,
        private readonly namedWindowsRepository: NamedWindowsRepository,
        private readonly logger: Logger
    ) {}

    async execute(options?: { reconcile?: boolean }): Promise<void> {
        try {
            this.logger.log('[STARTUP] Restoring window specifications...');

            const existing = await this.namedWindowsRepository.get();
            if (existing && !options?.reconcile) {
                this.logger.log('[STARTUP] NamedWindows already initialized, skipping restoration');
                return;
            }

            // Fetch the prioritized specifications from the repository
            const prioritizedSpecs = await this.prioritizedSpecsRepository.getPrioritizedSpecifications();

            if (!prioritizedSpecs) {
                this.logger.log('[STARTUP] No prioritized specifications found');
                return;
            }

            // Fetch all windows from the repository
            const windows = await this.windowRepository.getAllWindows();

            // Create a NamedWindows aggregate from the windows
            // (keeping still-valid assignments, so a config change doesn't reshuffle every window)
            const namedWindows = nameWindows(prioritizedSpecs, windows, existing?.getAssignments());

            // Save the NamedWindows aggregate
            await this.namedWindowsRepository.save(namedWindows);

            this.logger.log('[STARTUP] Window restoration complete');
        } catch (e) {
            this.logger.error('[STARTUP] Error restoring window specifications:', e);
            throw e;
        }
    }
}
