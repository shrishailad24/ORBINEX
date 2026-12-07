/**
 * ORBINEX LandWatch — AI Model Registry & Sensor Compatibility Guard
 *
 * Enforces AI_MODEL_INVENTORY.md verification boundaries:
 * - Preserves GeoShiftNet V2 / V2.1 verified checkpoints untouched
 * - Never invents missing checkpoints for ChangeFormer MiT-B1 or standalone SAR ResNet-34
 * - Never runs incompatible 3-band RGB imagery directly through 6-band or 12-band S2 models
 * - Captures full checkpoint SHA-256, input bands, sensor, and preprocessing provenance
 */

import fs from 'fs';
import path from 'path';
import { type ModelProvenanceRecord } from './types';

interface InventoryCheckpoint {
  model_name: string;
  version: string;
  checkpoint_path: string;
  sha256: string;
  sensor: string;
  input_bands: string;
  preprocessing: string;
  status: string;
}

interface InventoryManifest {
  discovered_checkpoints?: InventoryCheckpoint[];
}

export interface ModelSelectionRequest {
  requestedModel?: string;
  sensor: string;
  sensorFamily: 'OPTICAL' | 'SAR' | 'THERMAL' | 'MULTISPECTRAL';
  availableBands: string[];
}

export interface ModelCompatibilityCheck {
  compatible: boolean;
  code?: 'CHECKPOINT_MISSING' | 'INCOMPATIBLE_SENSOR_BANDS';
  provenance: ModelProvenanceRecord;
}

const MISSING_MODELS: Record<string, string> = {
  'changeformer mit-b1': 'ChangeFormer MiT-B1 checkpoint is marked CHECKPOINT_MISSING in AI_MODEL_INVENTORY.md and cannot be invoked.',
  changeformer: 'ChangeFormer MiT-B1 checkpoint is marked CHECKPOINT_MISSING in AI_MODEL_INVENTORY.md and cannot be invoked.',
  'sar siamese resnet-34': 'Standalone SAR Siamese ResNet-34 + Attention U-Net checkpoint is marked CHECKPOINT_MISSING in AI_MODEL_INVENTORY.md.',
  'resnet-34': 'Standalone SAR Siamese ResNet-34 checkpoint is marked CHECKPOINT_MISSING in AI_MODEL_INVENTORY.md.',
  prithvi: 'Prithvi-EO-2.0-300M is marked ARCHITECTURE_ONLY without local trained weights.',
};

function readAiInventory(): InventoryManifest | null {
  try {
    const p = path.resolve(process.cwd(), 'ai_model_inventory.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as InventoryManifest;
  } catch {
    return null;
  }
}

export function resolveVerifiedModelAndCheckBands(req: ModelSelectionRequest): ModelCompatibilityCheck {
  const requestedLower = (req.requestedModel || '').trim().toLowerCase();

  // 1. Refuse planned / missing checkpoints explicitly
  for (const [needle, reason] of Object.entries(MISSING_MODELS)) {
    if (requestedLower.includes(needle)) {
      return {
        compatible: false,
        code: 'CHECKPOINT_MISSING',
        provenance: {
          modelName: req.requestedModel || needle,
          modelVersion: 'UNAVAILABLE',
          checkpointPath: null,
          checkpointHash: null,
          sensor: req.sensor,
          inputBands: req.availableBands,
          preprocessingConfig: 'none',
          verificationStatus: 'CHECKPOINT_MISSING',
          provenanceNote: reason,
        },
      };
    }
  }

  const inventory = readAiInventory();
  const checkpoints = inventory?.discovered_checkpoints || [];

  // 2. If a 6-band / 12-band GeoShiftNet model is explicitly requested, enforce band & sensor match
  if (requestedLower.includes('geoshift')) {
    const candidate =
      checkpoints.find(
        (c) =>
          c.status === 'VALIDATED_FOR_INFERENCE' &&
          c.checkpoint_path.includes('MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed42'),
      ) || checkpoints.find((c) => c.status === 'VALIDATED_FOR_INFERENCE' && c.model_name.includes('GeoShiftNet V2.1'));

    if (!candidate) {
      return {
        compatible: false,
        code: 'CHECKPOINT_MISSING',
        provenance: {
          modelName: req.requestedModel || 'GeoShiftNet V2.1',
          modelVersion: 'v2.1-continuation',
          checkpointPath: null,
          checkpointHash: null,
          sensor: req.sensor,
          inputBands: req.availableBands,
          preprocessingConfig: 'none',
          verificationStatus: 'CHECKPOINT_MISSING',
          provenanceNote: 'Verified GeoShiftNet V2.1 checkpoint missing from workspace.',
        },
      };
    }

    const requiredBands = ['B02', 'B03', 'B04', 'B08', 'B11', 'B12'];
    const bandSet = new Set(req.availableBands.map((b) => b.toUpperCase()));
    const hasAllSix = requiredBands.every((b) => bandSet.has(b));
    if (req.sensorFamily !== 'OPTICAL' || !hasAllSix) {
      return {
        compatible: false,
        code: 'INCOMPATIBLE_SENSOR_BANDS',
        provenance: {
          modelName: candidate.model_name,
          modelVersion: candidate.version,
          checkpointPath: candidate.checkpoint_path,
          checkpointHash: candidate.sha256,
          sensor: req.sensor,
          inputBands: req.availableBands,
          preprocessingConfig: 'blocked_band_mismatch',
          verificationStatus: 'INCOMPATIBLE_SENSOR_BANDS',
          provenanceNote: `${candidate.model_name} requires Sentinel-2 6-band cube [B02,B03,B04,B08,B11,B12]; supplied ${req.sensor} bands [${req.availableBands.join(', ') || 'RGB only'}]. Refusing unsafe inference.`,
        },
      };
    }

    return {
      compatible: true,
      provenance: {
        modelName: candidate.model_name,
        modelVersion: candidate.version,
        checkpointPath: candidate.checkpoint_path,
        checkpointHash: candidate.sha256,
        sensor: req.sensor,
        inputBands: requiredBands,
        preprocessingConfig: candidate.preprocessing,
        verificationStatus: 'VALIDATED_FOR_INFERENCE',
        provenanceNote: `GeoShiftNet V2.1 verified checkpoint (historically evaluated at 0.2358 ± 0.0055 OSCD OOD F1; requires 0.5px co-registration).`,
      },
    };
  }

  // 3. Default sensor-matched radiometric/structural change analyzer for visual RGB/SAR COGs
  return {
    compatible: true,
    provenance: {
      modelName: 'ORBINEX Radiometric Change Analyzer',
      modelVersion: 'analyzer-v1.0',
      checkpointPath: 'src/lib/satellite/analyzer.py',
      checkpointHash: null,
      sensor: req.sensor,
      inputBands: req.availableBands.length > 0 ? req.availableBands : req.sensorFamily === 'SAR' ? ['VV'] : ['B04', 'B03', 'B02'],
      preprocessingConfig: 'percentile_stretch_2_98_diff_threshold_aligned_grid',
      verificationStatus: 'RADIOMETRIC_ANALYZER',
      provenanceNote:
        'Sensor-matched paired radiometric difference + phase-correlation alignment pipeline; preserves GeoShiftNet V2.1 checkpoints strictly for 6-band Sentinel-2 cubes.',
    },
  };
}
