import { describe, it, expect, vi } from 'vitest';
import { UpdateTabService } from './UpdateTabService';
import {
    makeLogger, makeNamedWindows, makeNamedWindowsRepository, makeWindowRepository,
    tab, windowId, prioritizedSpecs, emailSpec, defaultSpec,
} from './testUtils';
import { createNamedWindows, type NamedWindows } from '../../domain/NamedWindows';

describe('UpdateTabService', () => {
    it('calls updateTab on the aggregate and saves the result', async () => {
        const currentWindowId = windowId('win-a');
        const t = tab(1, 'https://example.com');
        const updatedAggregate = makeNamedWindows();
        const namedWindows = makeNamedWindows({ updateTab: vi.fn().mockReturnValue(updatedAggregate) });
        const repository = makeNamedWindowsRepository(namedWindows);
        const service = new UpdateTabService(repository, makeWindowRepository(), makeLogger());

        await service.execute(t, currentWindowId);

        expect(namedWindows.updateTab).toHaveBeenCalledWith(t, currentWindowId);
        expect(repository.save).toHaveBeenCalledWith(updatedAggregate);
    });

    it('drops assignments to windows that no longer exist before routing', async () => {
        // [EMAIL] is still bound to win-dead, e.g. because its close event was missed
        const namedWindows = createNamedWindows(prioritizedSpecs, new Map([
            [windowId('win-dead'), emailSpec.name],
            [windowId('win-a'), defaultSpec.name],
        ]));
        const repository = makeNamedWindowsRepository(namedWindows);
        const windowRepo = makeWindowRepository({
            getLiveWindowIds: vi.fn().mockResolvedValue(new Set([windowId('win-a')])),
        });

        await new UpdateTabService(repository, windowRepo, makeLogger())
            .execute(tab(1, 'https://mail.google.com/inbox'), windowId('win-a'));

        const saved: NamedWindows = (repository.save as ReturnType<typeof vi.fn>).mock.calls[0]![0];
        expect(saved.getEvents().map(e => e.type)).toEqual(['NEW_WINDOW_CREATED']);
        expect(saved.getWindowId(emailSpec)).not.toBe(windowId('win-dead'));
    });

    it('throws when NamedWindows is not yet initialized', async () => {
        const repository = makeNamedWindowsRepository(null);
        const service = new UpdateTabService(repository, makeWindowRepository(), makeLogger());

        await expect(service.execute(tab(1, 'https://example.com'), windowId('win-a')))
            .rejects.toThrow('NamedWindows not initialized');
    });

    it('re-throws errors from updateTab', async () => {
        const namedWindows = makeNamedWindows({
            updateTab: vi.fn().mockImplementation(() => { throw new Error('domain error'); })
        });
        const service = new UpdateTabService(makeNamedWindowsRepository(namedWindows), makeWindowRepository(), makeLogger());

        await expect(service.execute(tab(1, 'https://example.com'), windowId('win-a')))
            .rejects.toThrow('domain error');
    });
});
