import type { HandleTabMovedUseCase } from "../ports/in/HandleTabMovedUseCase";
import type { TabMovedEvent } from "../../domain/events/TabMovedEvent";
import type { WindowRepository } from "../ports/out/WindowRepository";
import type { Logger } from "../ports/Logger";

export class HandleTabMovedService implements HandleTabMovedUseCase {
    constructor(
        private readonly windowRepository: WindowRepository,
        private readonly logger: Logger
    ) {}

    async execute(event: TabMovedEvent): Promise<void> {
        const { tab, fromWindowId, toWindowId } = event;

        this.logger.log(`[EVENT] Tab ${tab.id} moved from ${fromWindowId} to ${toWindowId}`);

        const fromWindow = await this.windowRepository.getWindowByDomainId(fromWindowId);
        // Only close the source window if the tab being moved is literally its last tab —
        // a length check alone would close a window holding some *other* tab after a stale event.
        const isOnlyTab = fromWindow !== null
            && fromWindow.tabs.length === 1
            && fromWindow.tabs[0]!.id === tab.id;

        await this.windowRepository.moveTab(tab, toWindowId);
        this.logger.log(`[EVENT] Tab ${tab.id} moved`);

        if (isOnlyTab) {
            await this.windowRepository.closeWindow(fromWindowId);
        }
    }
}
