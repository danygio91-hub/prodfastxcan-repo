import { describe, expect, it } from 'vitest';
import {
  isUnifiedOdlNumber,
  resolveDefaultOdlForJob,
  mergeUnifiedHeaderColumns,
  selectPreferredJobOrderDoc,
  hasOdlConflictInSameYear,
  isConcludedJobStatus,
  resolveJobAnnoCompetenza,
} from './odl-unification-utils';
import { computeNextChildOrdinePF, normalizeChildJobId } from './job-split-logic';
import { DEFAULT_ODL_CONFIG } from './odl-config';
import { extractAnnoCompetenza } from './utils';

describe('FASE 146: odl-unification-utils', () => {
  describe('isUnifiedOdlNumber', () => {
    it('restituisce true quando numeroODLInterno coincide con ordinePF (trim + case-insensitive)', () => {
      expect(isUnifiedOdlNumber('896/PF_1', '896/PF_1')).toBe(true);
      expect(isUnifiedOdlNumber(' 896/pf_1 ', '896/PF_1')).toBe(true);
      expect(isUnifiedOdlNumber('1000/PF', '1000/pf')).toBe(true);
    });

    it('restituisce false per BOZZA, N/D, placeholder o vecchi ODL progressivi diversi da ordinePF', () => {
      expect(isUnifiedOdlNumber('896/PF_1', 'BOZZA')).toBe(false);
      expect(isUnifiedOdlNumber('896/PF_1', 'bozza')).toBe(false);
      expect(isUnifiedOdlNumber('896/PF_1', 'N/D')).toBe(false);
      expect(isUnifiedOdlNumber('896/PF_1', '')).toBe(false);
      expect(isUnifiedOdlNumber('896/PF_1', null)).toBe(false);
      expect(isUnifiedOdlNumber('741/PF', '2465-26')).toBe(false);
      expect(isUnifiedOdlNumber('', '896/PF_1')).toBe(false);
    });
  });

  describe('resolveDefaultOdlForJob', () => {
    it('mantiene il valore ODL valido già presente sulla commessa', () => {
      expect(resolveDefaultOdlForJob({ ordinePF: '741/PF', numeroODLInterno: '2465-26' })).toBe('2465-26');
      expect(resolveDefaultOdlForJob({ ordinePF: '896/PF_1', numeroODL: 'RG.1' })).toBe('RG.1');
    });

    it('restituisce job.ordinePF.trim() quando ODL è N/D, BOZZA o assente', () => {
      expect(resolveDefaultOdlForJob({ ordinePF: ' 896/PF_1 ', numeroODLInterno: 'N/D' })).toBe('896/PF_1');
      expect(resolveDefaultOdlForJob({ ordinePF: '896/PF_1', numeroODLInterno: 'BOZZA' })).toBe('896/PF_1');
      expect(resolveDefaultOdlForJob({ ordinePF: '1000/PF', numeroODLInterno: null, numeroODL: '' })).toBe('1000/PF');
    });
  });

  describe('mergeUnifiedHeaderColumns', () => {
    it('fonde ordinePf e numeroOdl sommando le larghezze (30% + 30% = 60%) quando isUnified è true senza mutare la config originale', () => {
      const originalCols = DEFAULT_ODL_CONFIG.header.columns.map((c) => ({ ...c }));
      const snapshot = JSON.stringify(originalCols);

      const merged = mergeUnifiedHeaderColumns(originalCols, true);

      expect(merged).toHaveLength(3);
      expect(merged[0].field).toBe('reparto');
      expect(merged[0].width).toBe('20%');
      expect(merged[1].field).toBe('dataOdl');
      expect(merged[1].width).toBe('20%');
      expect(merged[2].field).toBe('ordinePf');
      expect(merged[2].label).toBe('NUMERO ORDINE PF');
      expect(merged[2].width).toBe('60%');

      // Nessuna mutazione sull'oggetto sorgente del Designer ODL
      expect(JSON.stringify(originalCols)).toBe(snapshot);
    });

    it('lascia le colonne invariate quando isUnified è false (vecchie commesse 741/PF + 2465-26 o BOZZA)', () => {
      const originalCols = DEFAULT_ODL_CONFIG.header.columns;
      const untouched = mergeUnifiedHeaderColumns(originalCols, false);

      expect(untouched).toHaveLength(4);
      expect(untouched[2]).toEqual(originalCols[2]);
      expect(untouched[3]).toEqual(originalCols[3]);
    });

    it('non fonde se una delle due colonne è nascosta nel Designer ODL', () => {
      const customCols = DEFAULT_ODL_CONFIG.header.columns.map((c) =>
        c.field === 'numeroOdl' ? { ...c, visible: false } : { ...c }
      );
      const res = mergeUnifiedHeaderColumns(customCols, true);
      expect(res).toHaveLength(4);
      expect(res[2].width).toBe('30%');
    });
  });

  describe('Risoluzione commessa multi-anno (selectPreferredJobOrderDoc)', () => {
    it('tra 1000/PF 2026 CHIUSO e 1000/PF 2027 In Produzione sceglie sempre la 2027 attiva', () => {
      const doc2026Closed = {
        id: '1000-PF_2026',
        ordinePF: '1000/PF',
        annoCompetenza: 2026,
        status: 'CHIUSO',
      };
      const doc2027Active = {
        id: '1000-PF_2027',
        ordinePF: '1000/PF',
        annoCompetenza: 2027,
        status: 'In Produzione',
      };

      expect(selectPreferredJobOrderDoc([doc2026Closed, doc2027Active])?.id).toBe('1000-PF_2027');
      expect(selectPreferredJobOrderDoc([doc2027Active, doc2026Closed])?.id).toBe('1000-PF_2027');
    });

    it('tra documento legacy 1000-PF chiuso (SPEDITA/ANNULLATA/CHIUSO) e 1000-PF_2027 attivo sceglie sempre 1000-PF_2027', () => {
      const legacyClosed = {
        id: '1000-PF',
        ordinePF: '1000/PF',
        status: 'SPEDITA',
        dataConsegnaFinale: '2026-03-10',
      };
      const doc2027Active = {
        id: '1000-PF_2027',
        ordinePF: '1000/PF',
        annoCompetenza: 2027,
        status: 'DA_INIZIARE',
      };

      expect(selectPreferredJobOrderDoc([legacyClosed, doc2027Active])?.id).toBe('1000-PF_2027');
      expect(isConcludedJobStatus('ANNULLATA')).toBe(true);
      expect(isConcludedJobStatus('SPEDITA')).toBe(true);
      expect(isConcludedJobStatus('CHIUSO')).toBe(true);
      expect(isConcludedJobStatus('IN_PRODUZIONE')).toBe(false);
    });

    it('se tutte le commesse sono concluse, sceglie quella con annoCompetenza maggiore', () => {
      const legacyClosed = {
        id: '1000-PF',
        ordinePF: '1000/PF',
        status: 'CHIUSO',
        dataConsegnaFinale: '2025-11-15',
      };
      const doc2026Closed = {
        id: '1000-PF_2026',
        ordinePF: '1000/PF',
        annoCompetenza: 2026,
        status: 'SPEDITA',
      };
      expect(selectPreferredJobOrderDoc([legacyClosed, doc2026Closed])?.id).toBe('1000-PF_2026');
    });
  });

  describe('Unicità ODL per annoCompetenza e Split multi-anno', () => {
    it('consente lo stesso ODL in anni diversi (2026 vs 2027) ma blocca duplicati nello stesso anno', () => {
      const existing2026 = {
        id: '1000-PF_2026',
        ordinePF: '1000/PF',
        numeroODL: '1000/PF',
        numeroODLInterno: '1000/PF',
        annoCompetenza: 2026,
      };
      const existing2027Other = {
        id: '1001-PF_2027',
        ordinePF: '1001/PF',
        numeroODL: '1000/PF',
        numeroODLInterno: '1000/PF',
        annoCompetenza: 2027,
      };

      // Stesso ODL su commessa 2027 quando esiste solo su 2026 -> nessun conflitto
      expect(hasOdlConflictInSameYear([existing2026], '1000-PF_2027', 2027)).toBeUndefined();

      // Stesso ODL su commessa 2027 quando esiste su un'altra commessa 2027 -> conflitto
      expect(hasOdlConflictInSameYear([existing2026, existing2027Other], '1000-PF_2027', 2027)?.id).toBe('1001-PF_2027');

      // Esclude il documento stesso
      expect(hasOdlConflictInSameYear([existing2026], '1000-PF_2026', 2026)).toBeUndefined();
    });

    it('genera ID figlio split con suffisso _YYYY (es. 1000-PF_1_2027) senza collidere con il 2026', () => {
      expect(normalizeChildJobId('779/PF.2_1', 2027)).toBe('779-PF.2_1_2027');
      expect(computeNextChildOrdinePF('1000/PF', [], 2027)).toEqual({
        childOrdinePF: '1000/PF_1',
        suffixNumber: 1,
        childDocId: '1000-PF_1_2027',
      });
      expect(resolveJobAnnoCompetenza({ id: '1000-PF_1_2027' })).toBe(2027);
    });

    it('extractAnnoCompetenza senza data ordine usa anno emissione corrente (non data consegna futura)', () => {
      const emissionDec2026 = new Date(2026, 11, 20, 10, 0, 0);
      expect(extractAnnoCompetenza(undefined, emissionDec2026)).toBe(2026);
      expect(extractAnnoCompetenza('2026-12-20')).toBe(2026);
    });
  });
});

