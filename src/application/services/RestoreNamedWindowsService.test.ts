import { describe, it, expect, vi } from 'vitest';
import { RestoreNamedWindowsService } from './RestoreNamedWindowsService';
import {
    makeLogger, makeNamedWindows, makeNamedWindowsRepository,
    makeWindowRepository, makeSpecsRepository,
    emailSpec, tab, windowId,
} from './testUtils';
import type { NamedWindows } from '../../domain/NamedWindows';
import { createWindow } from '../../domain/windows/Window';

describe('RestoreNamedWindowsService', () => {
    it('skips restoration when NamedWindows is already initialized', async () => {
        const namedWindowsRepo = makeNamedWindowsRepository(makeNamedWindows());
        const windowRepo = makeWindowRepository();
        const service = new RestoreNamedWindowsService(windowRepo, makeSpecsRepository(), namedWindowsRepo, makeLogger());

        await service.execute();

        expect(windowRepo.getAllWindows).not.toHaveBeenCalled();
        expect(namedWindowsRepo.save).not.toHaveBeenCalled();
    });

    it('skips restoration when no specifications are found', async () => {
        const namedWindowsRepo = makeNamedWindowsRepository(null);
        const specsRepo = makeSpecsRepository();
        specsRepo.getPrioritizedSpecifications = vi.fn().mockResolvedValue(null);
        const windowRepo = makeWindowRepository();
        const service = new RestoreNamedWindowsService(windowRepo, specsRepo, namedWindowsRepo, makeLogger());

        await service.execute();

        expect(namedWindowsRepo.save).not.toHaveBeenCalled();
    });

    it('fetches all windows, classifies them, and saves the aggregate', async () => {
        const wins = [createWindow(windowId('win-a'), [tab(1, 'https://mail.google.com/inbox')])];
        const namedWindowsRepo = makeNamedWindowsRepository(null);
        const windowRepo = makeWindowRepository({ getAllWindows: vi.fn().mockResolvedValue(wins) });
        const service = new RestoreNamedWindowsService(windowRepo, makeSpecsRepository(), namedWindowsRepo, makeLogger());

        await service.execute();

        expect(windowRepo.getAllWindows).toHaveBeenCalled();
        expect(namedWindowsRepo.save).toHaveBeenCalledOnce();
    });

    it('saves a NamedWindows that has the correct window assigned to the email spec', async () => {
        const wins = [createWindow(windowId('win-a'), [tab(1, 'https://mail.google.com/inbox')])];
        const namedWindowsRepo = makeNamedWindowsRepository(null);
        const windowRepo = makeWindowRepository({ getAllWindows: vi.fn().mockResolvedValue(wins) });
        const service = new RestoreNamedWindowsService(windowRepo, makeSpecsRepository(), namedWindowsRepo, makeLogger());

        await service.execute();

        const savedAggregate: NamedWindows = (namedWindowsRepo.save as ReturnType<typeof vi.fn>).mock.calls[0]![0];
        expect(savedAggregate.getWindowId(emailSpec)).toBe(windowId('win-a'));
    });
});


describe('RestoreNamedWindowsService — reconcile', () => {
    it('keeps existing valid assignments and re-applies them', async () => {
        const { createNamedWindows } = await import('../../domain/NamedWindows');
        const { prioritizedSpecs, defaultSpec } = await import('./testUtils');
        // win-a is the [EMAIL] window but currently only holds a non-email tab
        const existing = createNamedWindows(prioritizedSpecs, new Map([[windowId('win-a'), emailSpec.name]]));
        const wins = [
            createWindow(windowId('win-a'), [tab(1, 'https://example.com')]),
            createWindow(windowId('win-b'), [tab(2, 'https://example.org')]),
        ];
        const namedWindowsRepo = makeNamedWindowsRepository(existing);
        const windowRepo = makeWindowRepository({ getAllWindows: vi.fn().mockResolvedValue(wins) });
        const service = new RestoreNamedWindowsService(windowRepo, makeSpecsRepository(), namedWindowsRepo, makeLogger());

        await service.execute({ reconcile: true });

        const saved: NamedWindows = (namedWindowsRepo.save as ReturnType<typeof vi.fn>).mock.calls[0]![0];
        expect(saved.getWindowId(emailSpec)).toBe(windowId('win-a'));
        expect(saved.getWindowId(defaultSpec)).toBe(windowId('win-b'));
        expect(saved.getEvents().map(e => e.type)).toEqual(['WINDOW_SPEC_ASSIGNED', 'WINDOW_SPEC_ASSIGNED']);
    });
});
