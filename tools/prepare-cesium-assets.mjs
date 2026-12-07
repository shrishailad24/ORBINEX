import { cp, mkdir, rm, access } from 'node:fs/promises';
import { constants } from 'node:fs';

const root = new URL('../', import.meta.url);
const srcCesium = new URL('node_modules/cesium/Build/Cesium/', root);
const dstCesium = new URL('public/vendor/cesium/', root);

try {
  await access(srcCesium, constants.R_OK);
} catch {
  console.warn('prepare-cesium-assets: cesium build directory not found; skipping asset copy');
  process.exit(0);
}

await rm(dstCesium, { recursive: true, force: true });
await mkdir(dstCesium, { recursive: true });

for (const entry of ['Assets', 'ThirdParty', 'Widgets', 'Workers', 'Cesium.js']) {
  await cp(new URL(entry, srcCesium), new URL(entry, dstCesium), { recursive: true });
}

console.log('prepare-cesium-assets: copied Cesium runtime assets to public/vendor/cesium/');
