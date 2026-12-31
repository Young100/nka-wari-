import { AppError } from './errors.ts';

/**
 * Refuse volatile CRM/billing writes in authenticated mode.
 * Demo mode deliberately keeps its local in-memory behavior.
 */
export function ensurePersistentBusinessOperations(
  mode: 'DEMO' | 'AUTHENTICATED',
  operationsAvailable: boolean
): void {
  if (mode === 'AUTHENTICATED' && !operationsAvailable) {
    throw new AppError(
      'Cette opération commerciale n’est pas encore reliée à un stockage persistant. Aucune donnée n’a été enregistrée. Les fonctions déjà disponibles restent accessibles.',
      { code: 'SERVER', retryable: false }
    );
  }
}
