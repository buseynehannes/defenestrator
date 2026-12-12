/**
 * RestoreNamedWindowsUseCase input port
 * Defines the contract for restoring named windows after startup
 */

export interface RestoreNamedWindowsUseCase {
    /**
     * Execute the use case to restore named windows from browser windows.
     *
     * By default this is a no-op when the aggregate is already initialized. With `reconcile`
     * (used after a configuration change), existing assignments that are still valid are kept,
     * themes/titles are re-applied, and only unassigned windows are classified.
     */
    execute(options?: { reconcile?: boolean }): Promise<void>;
}

