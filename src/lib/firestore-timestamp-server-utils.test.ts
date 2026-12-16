import { describe, expect, it } from 'vitest';
import * as admin from 'firebase-admin';
import type { JobPhase } from '@/types';
import {
  isPlainTimestampLikeObject,
  normalizePhasesForFirestore,
  sanitizeForFirestorePreservingTimestamps,
  toFirestoreTimestampOrNull,
} from './firestore-timestamp-server-utils';
import {
  convertTimestampsToDates,
  formatDuration,
  getRomeDayBounds,
  getStartOfDayRome,
  parseRobustDate,
} from './utils';

describe('FASE 137-BIS: SSoT Timestamp & Europe/Rome Helpers', () => {
  it('converte plain object {_seconds,_nanoseconds} e {seconds,nanoseconds} in veri admin.firestore.Timestamp con parità esatta', () => {
    const plainUnderscore = { _seconds: 1796884341, _nanoseconds: 584000000 };
    const ts1 = toFirestoreTimestampOrNull(plainUnderscore);
    expect(ts1).toBeInstanceOf(admin.firestore.Timestamp);
    expect(ts1?.seconds).toBe(1796884341);
    expect(ts1?.nanoseconds).toBe(584000000);

    const plainSubMs = { seconds: 1796907363, nanoseconds: 138456789 };
    const ts2 = toFirestoreTimestampOrNull(plainSubMs);
    expect(ts2).toBeInstanceOf(admin.firestore.Timestamp);
    expect(ts2?.seconds).toBe(1796907363);
    expect(ts2?.nanoseconds).toBe(138456789);

    expect(isPlainTimestampLikeObject(plainUnderscore)).toBe(true);
    expect(isPlainTimestampLikeObject(plainSubMs)).toBe(true);
    expect(isPlainTimestampLikeObject(ts1)).toBe(false);
    expect(isPlainTimestampLikeObject(new Date())).toBe(false);
    expect(isPlainTimestampLikeObject({ seconds: 10, extra: 'no' })).toBe(false);
    expect(toFirestoreTimestampOrNull(null)).toBeNull();
    expect(toFirestoreTimestampOrNull('not-a-date')).toBeNull();
  });

  it('normalizePhasesForFirestore & sanitizeForFirestorePreservingTimestamps rimuovono undefined e preservano/ripristinano Timestamp reali', () => {
    const validTs = new admin.firestore.Timestamp(1796907363, 138000000);
    const validEndTs = new admin.firestore.Timestamp(1796910907, 361000000);

    const phases: JobPhase[] = [
      {
        id: 'phase-template-1',
        name: 'Taglio Treccia/Corda',
        type: 'preparation',
        status: 'completed',
        sequence: 1,
        materialReady: true,
        departmentCodes: ['MAG'],
        pauseReason: undefined,
        workPeriods: [
          {
            operatorId: 'op-1796820974308',
            start: { _seconds: 1796884341, _nanoseconds: 584000000 } as any,
            end: { _seconds: 1796901698, _nanoseconds: 293000000 } as any,
            reason: 'Pausa Personale/Fine Turno',
          },
          {
            operatorId: 'op-1796820974308',
            start: validTs as any,
            end: validEndTs as any,
            reason: undefined,
          },
          {
            operatorId: 'op-active',
            start: new Date('2026-12-10T14:00:00.000Z'),
            end: null,
          },
        ],
        materialConsumptions: [
          {
            materialCode: 'CORDARAME60',
            timestamp: { seconds: 1796907400, nanoseconds: 500000000 },
          } as any,
        ],
      },
    ];

    const normalized = normalizePhasesForFirestore(phases);
    expect(normalized).toHaveLength(1);
    expect('pauseReason' in normalized[0]).toBe(false);

    const wps = normalized[0].workPeriods as any[];
    expect(wps[0].start).toBeInstanceOf(admin.firestore.Timestamp);
    expect(wps[0].start.seconds).toBe(1796884341);
    expect(wps[0].start.nanoseconds).toBe(584000000);
    expect(wps[0].end).toBeInstanceOf(admin.firestore.Timestamp);
    expect(wps[0].end.seconds).toBe(1796901698);
    expect(wps[0].end.nanoseconds).toBe(293000000);

    // Timestamp già validi intatti, reason undefined rimossa
    expect(wps[1].start).toBeInstanceOf(admin.firestore.Timestamp);
    expect(wps[1].start.seconds).toBe(1796907363);
    expect(wps[1].start.nanoseconds).toBe(138000000);
    expect('reason' in wps[1]).toBe(false);

    // Date convertita a Timestamp, end null preservato
    expect(wps[2].start).toBeInstanceOf(admin.firestore.Timestamp);
    expect(wps[2].end).toBeNull();

    // materialConsumptions timestamp convertito
    const mcTs = (normalized[0].materialConsumptions[0] as any).timestamp;
    expect(mcTs).toBeInstanceOf(admin.firestore.Timestamp);
    expect(mcTs.seconds).toBe(1796907400);
    expect(mcTs.nanoseconds).toBe(500000000);

    // FieldValue sentinel preservato
    const sentinelPayload = sanitizeForFirestorePreservingTimestamps({
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      dropMe: undefined,
    });
    expect('dropMe' in sentinelPayload).toBe(false);
    expect(sentinelPayload.updatedAt).toBeInstanceOf(admin.firestore.FieldValue);
  });

  it('parseRobustDate, convertTimestampsToDates e formatDuration non producono mai Invalid Date o NaN:NaN:NaN', () => {
    const ts = new admin.firestore.Timestamp(1796884341, 584000000);
    const plainUnder = { _seconds: 1796884341, _nanoseconds: 584000000 };
    const plainStd = { seconds: 1796884341, nanoseconds: 584000000 };

    expect(parseRobustDate(ts)?.getTime()).toBe(1796884341584);
    expect(parseRobustDate(plainUnder)?.getTime()).toBe(1796884341584);
    expect(parseRobustDate(plainStd)?.getTime()).toBe(1796884341584);
    expect(parseRobustDate(new Date('2026-12-10T06:32:21.584Z'))?.toISOString()).toBe('2026-12-10T06:32:21.584Z');
    expect(parseRobustDate(null)).toBeNull();
    expect(parseRobustDate(undefined)).toBeNull();
    expect(parseRobustDate('invalid-date-value')).toBeNull();
    expect(parseRobustDate(new Date('invalid'))).toBeNull();

    const converted = convertTimestampsToDates({
      wp: { start: plainUnder, end: plainStd },
      invalid: new Date('invalid'),
    });
    expect(converted.wp.start).toBeInstanceOf(Date);
    expect(converted.wp.start.getTime()).toBe(1796884341584);
    expect(converted.wp.end).toBeInstanceOf(Date);
    expect(converted.wp.end.getTime()).toBe(1796884341584);
    expect(converted.invalid).toBeNull();

    expect(formatDuration(NaN)).toBe('00:00:00');
    expect(formatDuration(Infinity)).toBe('00:00:00');
    expect(formatDuration(-5000)).toBe('00:00:00');
    expect(formatDuration(0)).toBe('00:00:00');
    expect(formatDuration(3544 * 1000)).toBe('00:59:04');
    expect(formatDuration(17357 * 1000)).toBe('04:49:17');
  });

  it('calcola la mezzanotte esatta nel fuso Europe/Rome (CET/CEST) escludendo le 20:00 del giorno precedente', () => {
    // Inverno CET (UTC+1): 2026-12-10 10:00 Rome = 2026-12-10T09:00:00.000Z
    const startDec10Rome = getStartOfDayRome(new Date('2026-12-10T09:00:00.000Z'));
    expect(startDec10Rome.toISOString()).toBe('2026-12-09T23:00:00.000Z');

    // Timbratura delle 20:00 Rome del giorno precedente (2026-12-09T19:00:00.000Z): NON deve entrare in Oggi
    const prevDay2000Rome = new Date('2026-12-09T19:00:00.000Z');
    expect(prevDay2000Rome >= startDec10Rome).toBe(false);

    // Timbratura delle 00:15 Rome di oggi (2026-12-09T23:15:00.000Z): DEVE entrare in Oggi
    const today0015Rome = new Date('2026-12-09T23:15:00.000Z');
    expect(today0015Rome >= startDec10Rome).toBe(true);

    // Estate CEST (UTC+2): 2026-07-15
    const summerBounds = getRomeDayBounds('2026-07-15');
    expect(summerBounds.start.toISOString()).toBe('2026-07-14T22:00:00.000Z');
    expect(summerBounds.end.toISOString()).toBe('2026-07-15T21:59:59.999Z');
  });

  it('preserva materialStatus="missing" e materialReady=false applicati prima di normalizePhasesForFirestore', () => {
    const phases: any[] = [
      {
        id: 'phase-prod',
        name: 'Cablaggio',
        type: 'production',
        status: 'paused',
        sequence: 1,
        materialReady: true,
        departmentCodes: ['CP'],
        workPeriods: [
          {
            operatorId: 'op-1',
            start: new Date('2026-12-16T08:00:00.000Z'),
            end: new Date('2026-12-16T08:30:00.000Z'),
            reason: 'Manca Materiale',
          },
        ],
        materialConsumptions: [],
      },
    ];

    // Ordine corretto come in handlePhasePause fixato (FASE 144-B1)
    phases[0].materialStatus = 'missing';
    phases[0].materialReady = false;

    const normalized = normalizePhasesForFirestore(phases);
    expect((normalized[0] as any).materialStatus).toBe('missing');
    expect(normalized[0].materialReady).toBe(false);
    expect((normalized[0].workPeriods?.[0] as any)?.start).toBeInstanceOf(admin.firestore.Timestamp);
    expect((normalized[0].workPeriods?.[0] as any)?.end).toBeInstanceOf(admin.firestore.Timestamp);
  });
});

