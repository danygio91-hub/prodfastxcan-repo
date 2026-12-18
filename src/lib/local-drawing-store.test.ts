import { describe, it, expect } from 'vitest';
import {
  isSupportedDrawingFileName,
  extractDrawingBaseName,
  matchLocalDrawingFileName,
  matchLocalDrawingDetail,
  isValidRevisionSuffix,
  compareRevisionSuffixes,
} from './local-drawing-store';

describe('local-drawing-store pure matching engine (FASE 115-TER Step B)', () => {
  it('1. match esatto case-insensitive e con spazi interni preservati', () => {
    const files = [
      '003.e004.png',
      '2X240.850.50RRT VIS T7.jpg',
      'ALTRO_DISEGNO.jpeg',
      'CAMPIONE.webp',
    ];

    expect(matchLocalDrawingFileName('003.E004', files)).toBe('003.e004.png');
    expect(matchLocalDrawingFileName(' 003.E004 ', files)).toBe('003.e004.png');
    expect(matchLocalDrawingDetail('2X240.850.50RRT VIS T7', files)).toEqual({
      fileName: '2X240.850.50RRT VIS T7.jpg',
      matchKind: 'exact',
    });
    expect(matchLocalDrawingDetail('2x240.850.50rrt vis t7', files)).toEqual({
      fileName: '2X240.850.50RRT VIS T7.jpg',
      matchKind: 'exact',
    });
    // Spazi interni NON vengono rimossi: senza spazio non deve matchare un file con spazi
    expect(matchLocalDrawingFileName('2X240.850.50RRTVIST7', files)).toBeNull();
    expect(matchLocalDrawingFileName('campione', files)).toBe('CAMPIONE.webp');
  });

  it('2. priorità match esatto vs variante costruttiva suffissata (_R1691)', () => {
    const bothPresent = [
      '2X240.550.50PF3V0-T7_R1691.png',
      '2X240.550.50PF3V0-T7.png',
    ];

    // Il codice base sceglie SEMPRE il file esatto e MAI _R1691
    expect(matchLocalDrawingFileName('2X240.550.50PF3V0-T7', bothPresent)).toBe(
      '2X240.550.50PF3V0-T7.png'
    );
    // Il codice variante sceglie la propria variante esatta
    expect(matchLocalDrawingFileName('2X240.550.50PF3V0-T7_R1691', bothPresent)).toBe(
      '2X240.550.50PF3V0-T7_R1691.png'
    );

    // Se il file base manca, il codice base NON deve agganciare per errore _R1691
    const onlyVariant = ['2X240.550.50PF3V0-T7_R1691.png'];
    expect(matchLocalDrawingFileName('2X240.550.50PF3V0-T7', onlyVariant)).toBeNull();
    expect(isValidRevisionSuffix('R1691')).toBe(false);
  });

  it('3. fallback revisione CAD (<codice>_<REV>) seleziona la revisione più alta solo se manca il match esatto', () => {
    const revFiles = [
      'ZLH.A0803.1_AA.png',
      'ZLH.A0803.1_AD.png',
      'ZLH.A0803.1_AB.png',
      'XBB.A0308.3_AC.png',
    ];

    expect(compareRevisionSuffixes('AD', 'AB')).toBeGreaterThan(0);
    expect(compareRevisionSuffixes('AB', 'AA')).toBeGreaterThan(0);
    expect(compareRevisionSuffixes('AA', 'Z')).toBeGreaterThan(0);

    expect(matchLocalDrawingDetail('ZLH.A0803.1', revFiles)).toEqual({
      fileName: 'ZLH.A0803.1_AD.png',
      matchKind: 'revision_fallback',
    });

    expect(matchLocalDrawingDetail('XBB.A0308.3', revFiles)).toEqual({
      fileName: 'XBB.A0308.3_AC.png',
      matchKind: 'revision_fallback',
    });

    // Se esiste anche il match esatto senza suffisso, vince sul fallback revisione
    expect(
      matchLocalDrawingDetail('ZLH.A0803.1', [...revFiles, 'ZLH.A0803.1.png'])
    ).toEqual({
      fileName: 'ZLH.A0803.1.png',
      matchKind: 'exact',
    });
  });

  it('4. supporto varianti Windows-safe (/ e \\) e filtraggio rigoroso sole immagini', () => {
    const mixedFiles = [
      '1010_PF.png',
      '1010-BIS.jpg',
      '1020 TER.webp',
      'COD_01.JPEG',
      '1010_PF.pdf',
      'ZLH.A0803.1.dwg',
      '003.E004.dxf',
      'note.txt',
      'Thumbs.db',
    ];

    expect(isSupportedDrawingFileName('1010_PF.png')).toBe(true);
    expect(isSupportedDrawingFileName('COD_01.JPEG')).toBe(true);
    expect(isSupportedDrawingFileName('1010_PF.pdf')).toBe(false);
    expect(isSupportedDrawingFileName('ZLH.A0803.1.dwg')).toBe(false);
    expect(isSupportedDrawingFileName('003.E004.dxf')).toBe(false);
    expect(isSupportedDrawingFileName('Thumbs.db')).toBe(false);

    expect(extractDrawingBaseName('1010_PF.pdf')).toBeNull();
    expect(extractDrawingBaseName('1010_PF.png')).toBe('1010_PF');

    // Il PDF 1010_PF.pdf non interferisce; vince l'immagine Windows-safe
    expect(matchLocalDrawingDetail('1010/PF', mixedFiles)).toEqual({
      fileName: '1010_PF.png',
      matchKind: 'windows_safe',
    });
    expect(matchLocalDrawingDetail('1010/BIS', mixedFiles)).toEqual({
      fileName: '1010-BIS.jpg',
      matchKind: 'windows_safe',
    });
    expect(matchLocalDrawingDetail('1020/TER', mixedFiles)).toEqual({
      fileName: '1020 TER.webp',
      matchKind: 'windows_safe',
    });
    expect(matchLocalDrawingDetail('COD\\01', mixedFiles)).toEqual({
      fileName: 'COD_01.JPEG',
      matchKind: 'windows_safe',
    });

    // File non immagine ignorati sempre
    expect(matchLocalDrawingFileName('note', mixedFiles)).toBeNull();
    expect(matchLocalDrawingFileName('ZLH.A0803.1', mixedFiles)).toBeNull();
    expect(matchLocalDrawingFileName('', mixedFiles)).toBeNull();
  });

  it('5. a parità di basename privilegia .png > .webp > .jpg > .jpeg', () => {
    const dupFiles = ['ART.100.jpeg', 'ART.100.jpg', 'ART.100.webp', 'ART.100.png'];
    expect(matchLocalDrawingFileName('ART.100', dupFiles)).toBe('ART.100.png');
    expect(matchLocalDrawingFileName('ART.100', ['ART.100.jpeg', 'ART.100.jpg'])).toBe('ART.100.jpg');
  });
});

