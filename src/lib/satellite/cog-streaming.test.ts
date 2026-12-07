import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { getPythonBinary, getPythonBinaryForAsset } from './image-processor';

describe('ORBINEX COG Streaming & Asset Binary Routing', () => {
  it('routes GeoTIFF (.tif / .tiff) assets to .venv-geoshift when installed', () => {
    const tifUrl =
      'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/18/T/UN/2026/11/S2B_18TUN_20261120_0_L2A/TCI.tif';
    const selected = getPythonBinaryForAsset(tifUrl);
    const defaultPy = getPythonBinary();

    if (fs.existsSync(selected) && selected !== defaultPy) {
      expect(selected.toLowerCase()).toContain('.venv-geoshift');
    } else {
      expect(selected).toBe(defaultPy);
    }

    const tiffWithQuery = 'https://example.com/scene/VV.tiff?sig=abc';
    expect(getPythonBinaryForAsset(tiffWithQuery)).toBe(selected);
  });

  it('keeps standard Python binary for JPEG/PNG overview thumbnails', () => {
    const jpgUrl = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/18/T/UN/2026/11/S2B_18TUN_20261120_0_L2A/thumbnail.jpg';
    expect(getPythonBinaryForAsset(jpgUrl)).toBe(getPythonBinary());
    expect(getPythonBinaryForAsset('https://example.com/preview.png?w=640')).toBe(getPythonBinary());
  });

  it('distinguishes COG proxy URLs from overview thumbnail proxy URLs', () => {
    const cogRegex = /\.tiff?(\?|&|$)/i;
    const cogProxy =
      '/api/satellite/process?url=https%3A%2F%2Fsentinel-cogs.s3.us-west-2.amazonaws.com%2FTCI.tif&stretch=true&width=1024';
    const jpgProxy =
      '/api/satellite/process?url=https%3A%2F%2Fsentinel-cogs.s3.us-west-2.amazonaws.com%2Fthumbnail.jpg&stretch=true&width=640';

    expect(cogRegex.test(cogProxy)).toBe(true);
    expect(cogRegex.test(jpgProxy)).toBe(false);
  });
});
