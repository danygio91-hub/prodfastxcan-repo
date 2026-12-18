import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CLIENT_PROBLEM_TYPES,
  DEFAULT_GLOBAL_SETTINGS,
  DEFAULT_INCOMING_PROBLEM_TYPES,
  getProblemTypesForScope,
  normalizeProblemTypeScopes,
} from './settings-types';

describe('FASE 120-BIS — Problem types scopes & fallbacks', () => {
  it('tratta i motivi legacy privi di scopes come ["production"]', () => {
    expect(normalizeProblemTypeScopes(undefined)).toEqual(['production']);
    expect(normalizeProblemTypeScopes(null)).toEqual(['production']);
    expect(normalizeProblemTypeScopes([])).toEqual(['production']);
  });

  it('deduplica e filtra eventuali scopes non validi', () => {
    expect(
      normalizeProblemTypeScopes(['incoming', 'production', 'incoming', 'invalid' as any])
    ).toEqual(['incoming', 'production']);
  });

  it('restituisce i motivi legacy su scope production e i fallback su incoming/client', () => {
    const legacySettings = {
      productionProblemTypes: [
        { id: 'FERMO_MACCHINA', label: 'Fermo Macchina' },
        { id: 'MANCA_MATERIALE', label: 'Manca Materiale' },
      ],
    };

    const prod = getProblemTypesForScope(legacySettings, 'production');
    expect(prod.map((p) => p.id)).toEqual(['FERMO_MACCHINA', 'MANCA_MATERIALE']);
    expect(prod.every((p) => p.scopes?.includes('production'))).toBe(true);

    const incoming = getProblemTypesForScope(legacySettings, 'incoming');
    expect(incoming).toEqual(DEFAULT_INCOMING_PROBLEM_TYPES);

    const client = getProblemTypesForScope(legacySettings, 'client');
    expect(client).toEqual(DEFAULT_CLIENT_PROBLEM_TYPES);
  });

  it('filtra correttamente motivi multi-scope e ignora label vuote', () => {
    const customSettings = {
      productionProblemTypes: [
        { id: 'DANNEGGIATO', label: 'Materiale Danneggiato', scopes: ['incoming', 'client'] as ('incoming' | 'client')[] },
        { id: 'FERMO', label: 'Fermo Pressa', scopes: ['production'] as ('production')[] },
        { id: 'VUOTO', label: '   ', scopes: ['incoming'] as ('incoming')[] },
      ],
    };

    expect(getProblemTypesForScope(customSettings, 'incoming').map((p) => p.label)).toEqual([
      'Materiale Danneggiato',
    ]);
    expect(getProblemTypesForScope(customSettings, 'client').map((p) => p.label)).toEqual([
      'Materiale Danneggiato',
    ]);
    expect(getProblemTypesForScope(customSettings, 'production').map((p) => p.label)).toEqual([
      'Fermo Pressa',
    ]);
  });

  it('usa DEFAULT_GLOBAL_SETTINGS se settings è null/undefined', () => {
    expect(getProblemTypesForScope(null, 'production').map((p) => p.id)).toEqual(
      DEFAULT_GLOBAL_SETTINGS.productionProblemTypes.map((p) => p.id)
    );
    expect(getProblemTypesForScope(undefined, 'incoming')).toEqual(DEFAULT_INCOMING_PROBLEM_TYPES);
    expect(getProblemTypesForScope(undefined, 'client')).toEqual(DEFAULT_CLIENT_PROBLEM_TYPES);
  });
});

