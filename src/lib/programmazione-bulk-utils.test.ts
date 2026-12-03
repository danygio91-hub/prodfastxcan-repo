import { describe, it, expect } from 'vitest';
import type { JobOrder } from '@/types';
import { classifyBulkSelection, isCancelledJobStatus } from './programmazione-bulk-utils';

function makeJob(overrides: Partial<JobOrder> = {}): JobOrder {
  return {
    id: overrides.id || 'job-1',
    ordinePF: overrides.ordinePF || '100-PF',
    status: overrides.status || 'IN_PIANIFICAZIONE',
    phases: overrides.phases || [
      {
        id: 'p1',
        name: 'Taglio',
        department: 'CP',
        type: 'production',
        sequence: 1,
        status: 'pending',
        estimatedTimeMinutes: 30,
      } as any,
    ],
    ...overrides,
  } as JobOrder;
}

describe('classifyBulkSelection (FASE 113)', () => {
  it('1. con 7 commesse già In Produzione nasconde Avvia (startable = 0) e propone Ripristina + Spedisci', () => {
    const sevenInProduction: JobOrder[] = Array.from({ length: 7 }, (_, i) =>
      makeJob({
        id: `in-prod-${i + 1}`,
        ordinePF: `20${i + 1}-PF`,
        status: i % 2 === 0 ? 'DA_INIZIARE' : 'IN_PRODUZIONE',
      })
    );

    const result = classifyBulkSelection(sevenInProduction);

    expect(result.totalSelected).toBe(7);
    expect(result.startableJobs).toHaveLength(0);
    expect(result.showStartButton).toBe(false);

    expect(result.shippableJobs).toHaveLength(7);
    expect(result.showShipButton).toBe(true);
    expect(result.shipButtonLabel).toBe('Spedisci');

    expect(result.restorableJobs).toHaveLength(7);
    expect(result.showRestoreButton).toBe(true);
    expect(result.restoreButtonLabel).toBe('Ripristina');

    expect(result.resyncableJobs).toHaveLength(7);
    expect(result.showResyncBomButton).toBe(true);
    expect(result.resyncBomButtonLabel).toBe('Riallinea BOM');

    expect(result.deletableJobs).toHaveLength(0);
  });

  it('2. con selezione mista (2 Pianificate + 3 In Produzione) mostra Avvia (2), nasconde Ripristina e mantiene Spedisci per tutte e 5', () => {
    const mixed: JobOrder[] = [
      makeJob({ id: 'p1', status: 'IN_PIANIFICAZIONE' }),
      makeJob({ id: 'p2', status: 'pending' }),
      makeJob({ id: 'ip1', status: 'DA_INIZIARE' }),
      makeJob({ id: 'ip2', status: 'IN_PRODUZIONE' }),
      makeJob({ id: 'ip3', status: 'IN_PRODUZIONE' }),
    ];

    const result = classifyBulkSelection(mixed);

    expect(result.startableJobs.map((j) => j.id)).toEqual(['p1', 'p2']);
    expect(result.showStartButton).toBe(true);
    expect(result.startButtonLabel).toBe('Avvia (2)');

    expect(result.showRestoreButton).toBe(false);

    expect(result.shippableJobs).toHaveLength(5);
    expect(result.showShipButton).toBe(true);
    expect(result.shipButtonLabel).toBe('Spedisci');
  });

  it('3. con tutte commesse Pianificate mostra Avvia senza contatore ridondante e nasconde Ripristina', () => {
    const planned: JobOrder[] = [
      makeJob({ id: 'p1', status: 'IN_PIANIFICAZIONE' }),
      makeJob({ id: 'p2', status: 'planned' }),
      makeJob({ id: 'p3', status: 'pianificata' }),
    ];

    const result = classifyBulkSelection(planned);

    expect(result.startableJobs).toHaveLength(3);
    expect(result.showStartButton).toBe(true);
    expect(result.startButtonLabel).toBe('Avvia');
    expect(result.showRestoreButton).toBe(false);
    expect(result.deletableJobs).toHaveLength(3);
  });

  it('4. con mix di In Produzione, Completato Prod., Spedito e Annullata mostra contatori parziali corretti ed esclude Spedito/Annullata', () => {
    const mixed: JobOrder[] = [
      makeJob({ id: 'ip1', status: 'IN_PRODUZIONE' }),
      makeJob({ id: 'c1', status: 'completed', forcedCompletion: true }),
      makeJob({ id: 's1', status: 'SPEDITA' }),
      makeJob({ id: 's2', status: 'IN_PRODUZIONE', packingListId: 'PL-01' }),
      makeJob({ id: 'a1', status: 'Annullata' }),
    ];

    const result = classifyBulkSelection(mixed);

    expect(isCancelledJobStatus('Annullata')).toBe(true);
    expect(isCancelledJobStatus('CANCELLED')).toBe(true);
    expect(isCancelledJobStatus('IN_PRODUZIONE')).toBe(false);

    expect(result.startableJobs).toHaveLength(0);
    expect(result.showStartButton).toBe(false);

    expect(result.shippableJobs.map((j) => j.id)).toEqual(['ip1', 'c1']);
    expect(result.showShipButton).toBe(true);
    expect(result.shipButtonLabel).toBe('Spedisci (2)');

    expect(result.restorableJobs.map((j) => j.id)).toEqual(['ip1', 'c1']);
    expect(result.showRestoreButton).toBe(true);
    expect(result.restoreButtonLabel).toBe('Ripristina (2)');

    expect(result.resyncableJobs.map((j) => j.id)).toEqual(['ip1']);
    expect(result.showResyncBomButton).toBe(true);
    expect(result.resyncBomButtonLabel).toBe('Riallinea BOM (1)');
  });

  it('5. con sole commesse Spedite o Annullate nasconde Avvia, Spedisci e Ripristina', () => {
    const closed: JobOrder[] = [
      makeJob({ id: 's1', status: 'SPEDITA' }),
      makeJob({ id: 'a1', status: 'ANNULLATA' }),
    ];

    const result = classifyBulkSelection(closed);

    expect(result.showStartButton).toBe(false);
    expect(result.showShipButton).toBe(false);
    expect(result.showRestoreButton).toBe(false);
    expect(result.showResyncBomButton).toBe(false);
    expect(result.startableJobs).toHaveLength(0);
    expect(result.shippableJobs).toHaveLength(0);
    expect(result.restorableJobs).toHaveLength(0);
    expect(result.resyncableJobs).toHaveLength(0);
  });
});

