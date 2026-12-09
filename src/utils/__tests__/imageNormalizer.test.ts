import { describe, expect, it } from 'vitest';
import { assertDisplayableImage, prepareImageForUpload, sniffImageFormat, UnsupportedPhotoError } from '../imageNormalizer';

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
const file = (data: Uint8Array, name: string, type: string) => new File([new Uint8Array(data)], name, { type });

const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 0, 0, 0, 0, 0]);
const WEBP = bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ');
const HEIC = bytes([0, 0, 0, 0x18], 'ftypheic', [0, 0, 0, 0]);
const MIF1 = bytes([0, 0, 0, 0x1c], 'ftypmif1', [0, 0, 0, 0]);
const AVIF = bytes([0, 0, 0, 0x1c], 'ftypavif', [0, 0, 0, 0]);

describe('sniffImageFormat', () => {
  it('reads the real format from the bytes, whatever the name says', async () => {
    expect(await sniffImageFormat(file(JPEG, 'a.jpg', 'image/jpeg'))).toBe('jpeg');
    expect(await sniffImageFormat(file(PNG, 'a.png', 'image/png'))).toBe('png');
    expect(await sniffImageFormat(file(WEBP, 'a.webp', 'image/webp'))).toBe('webp');
    expect(await sniffImageFormat(file(HEIC, 'photo.webp', 'image/webp'))).toBe('heic');
    expect(await sniffImageFormat(file(MIF1, 'photo.jpg', ''))).toBe('heic');
    expect(await sniffImageFormat(file(AVIF, 'photo.jpg', 'image/jpeg'))).toBe('avif');
    expect(await sniffImageFormat(file(bytes('hello world!!!!!'), 'x.jpg', 'image/jpeg'))).toBe('unknown');
  });
});

describe('prepareImageForUpload', () => {
  it('passes JPEG, PNG and WebP straight through', async () => {
    for (const [data, name, type] of [[JPEG, 'a.jpg', 'image/jpeg'], [PNG, 'a.png', 'image/png'], [WEBP, 'a.webp', 'image/webp']] as const) {
      const f = file(data, name, type);
      expect(await prepareImageForUpload(f)).toBe(f);
    }
  });

  it('never returns an unconverted HEIC, even one disguised as .webp', async () => {
    // No HEIC decoder in this test environment -> conversion fails -> it must refuse, not upload the original.
    await expect(prepareImageForUpload(file(HEIC, 'photo.webp', 'image/webp'))).rejects.toBeInstanceOf(UnsupportedPhotoError);
  });

  it('refuses unreadable files instead of uploading them', async () => {
    await expect(prepareImageForUpload(file(bytes('not an image....'), 'x.jpg', 'image/jpeg'))).rejects.toBeInstanceOf(UnsupportedPhotoError);
  });
});

describe('assertDisplayableImage', () => {
  it('accepts formats every device shows and rejects the rest', async () => {
    await expect(assertDisplayableImage(file(JPEG, 'a.jpg', 'image/jpeg'))).resolves.toBeUndefined();
    await expect(assertDisplayableImage(file(HEIC, 'a.jpg', 'image/jpeg'))).rejects.toBeInstanceOf(UnsupportedPhotoError);
  });
});
