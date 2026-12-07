"""Multi-Modal, Multi-Task GeoShiftNet Architecture & Modality-Specific Encoders.

Reuses the verified MultiScaleSpatialEncoder and TemporalAttentionEncoder from
`geoshiftnet.models` without touching or replacing the baseline `GeoShiftNet`.
"""

from __future__ import annotations

from typing import Dict, Optional, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F

from ..models.spatial_encoder import MultiScaleSpatialEncoder
from ..models.temporal_encoder import TemporalAttentionEncoder


class SARModalityEncoder(nn.Module):
    """Convolutional stem encoding Sentinel-1 C-SAR (VV, VH) inputs into shared latent dim."""

    def __init__(self, in_channels: int = 2, hidden_dim: int = 32):
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv2d(in_channels, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=3, padding=2, dilation=2, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
        )
        # Learnable channel-wise reliability gate between Optical and SAR latent maps
        self.fusion_gate = nn.Sequential(
            nn.Conv2d(hidden_dim * 2, hidden_dim, kernel_size=1),
            nn.Sigmoid(),
        )

    def forward(self, opt_feat: torch.Tensor, sar: torch.Tensor) -> torch.Tensor:
        sar_feat = self.net(sar)
        alpha = self.fusion_gate(torch.cat([opt_feat, sar_feat], dim=1))
        return opt_feat + alpha * (sar_feat - opt_feat)


class TerrainAuxEncoder(nn.Module):
    """Lightweight context encoder for DEM elevation & JRC water occurrence layers."""

    def __init__(self, in_channels: int = 2, hidden_dim: int = 32):
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv2d(in_channels, hidden_dim // 2, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(4, hidden_dim // 2), hidden_dim // 2),
            nn.GELU(),
            nn.Conv2d(hidden_dim // 2, hidden_dim, kernel_size=1, bias=False),
        )
        self.gamma = nn.Parameter(torch.tensor(0.15))

    def forward(self, base_feat: torch.Tensor, aux: torch.Tensor) -> torch.Tensor:
        if aux.shape[-2:] != base_feat.shape[-2:]:
            aux = F.interpolate(aux, size=base_feat.shape[-2:], mode="bilinear", align_corners=False)
        return base_feat + torch.tanh(self.gamma) * self.net(aux)


class GeoShiftMultiTaskNet(nn.Module):
    """Shared GeoShiftNet spatial-temporal backbone with task-specific output heads."""

    def __init__(
        self,
        in_channels: int = 6,
        hidden_dim: int = 32,
        num_heads: int = 4,
        dropout: float = 0.2,
    ):
        super().__init__()
        self.hidden_dim = hidden_dim
        self.spatial_encoder = MultiScaleSpatialEncoder(
            in_channels=in_channels,
            hidden_dim=hidden_dim,
            dropout_rate=dropout,
        )
        self.temporal_encoder = TemporalAttentionEncoder(
            hidden_dim=hidden_dim,
            num_heads=num_heads,
            dropout_rate=min(0.15, dropout),
        )
        self.sar_encoder = SARModalityEncoder(in_channels=2, hidden_dim=hidden_dim)
        self.terrain_encoder = TerrainAuxEncoder(in_channels=2, hidden_dim=hidden_dim)

        self.proj = nn.Sequential(
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
        )

        # Task-specific heads (never share incompatible class semantics!)
        self.head_landcover_6 = nn.Sequential(
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=1),
            nn.GELU(),
            nn.Dropout2d(dropout * 0.5),
            nn.Conv2d(hidden_dim, 6, kernel_size=1),
        )
        self.head_ben19 = nn.Sequential(
            nn.Linear(hidden_dim, hidden_dim),
            nn.GELU(),
            nn.Dropout(dropout * 0.5),
            nn.Linear(hidden_dim, 19),
        )
        self.head_change_bin = nn.Sequential(
            nn.Conv2d(hidden_dim * 3, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Conv2d(hidden_dim, 1, kernel_size=1),
        )
        self.head_xview2_5 = nn.Sequential(
            nn.Conv2d(hidden_dim * 3, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Dropout2d(dropout * 0.5),
            nn.Conv2d(hidden_dim, 5, kernel_size=1),
        )
        self.head_building = nn.Sequential(
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Conv2d(hidden_dim, 1, kernel_size=1),
        )
        self.head_road = nn.Sequential(
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Conv2d(hidden_dim, 1, kernel_size=1),
        )
        self.head_second_sem = nn.Conv2d(hidden_dim, 7, kernel_size=1)

    def encode_single(
        self,
        x_opt: torch.Tensor,
        x_sar: Optional[torch.Tensor] = None,
        x_aux: Optional[torch.Tensor] = None,
    ) -> torch.Tensor:
        """Encodes a single observation `(B, C, H, W)` cleanly."""
        feat = self.spatial_encoder(x_opt)
        if x_sar is not None:
            feat = self.sar_encoder(feat, x_sar)
        if x_aux is not None:
            feat = self.terrain_encoder(feat, x_aux)
        return self.proj(feat)

    def encode_temporal(
        self,
        x_seq: torch.Tensor,
        valid_mask: Optional[torch.Tensor] = None,
        x_sar: Optional[torch.Tensor] = None,
        x_aux: Optional[torch.Tensor] = None,
    ) -> Tuple[torch.Tensor, Optional[torch.Tensor]]:
        """Encodes `(B, T, C, H, W)` or `(B, C, H, W)` inputs, returning `(fused, per_step)`."""
        if x_seq.ndim == 4:
            z = self.encode_single(x_seq, x_sar=x_sar, x_aux=x_aux)
            return z, None

        b, t, c, h, w = x_seq.shape
        flat = x_seq.reshape(b * t, c, h, w)
        f_flat = self.spatial_encoder(flat).reshape(b, t, self.hidden_dim, h, w)
        fused = self.temporal_encoder(f_flat, valid_mask=valid_mask)
        if x_sar is not None:
            fused = self.sar_encoder(fused, x_sar)
        if x_aux is not None:
            fused = self.terrain_encoder(fused, x_aux)
        return self.proj(fused), f_flat

    def forward_task(
        self,
        task_id: str,
        x_opt: torch.Tensor,
        valid_mask: Optional[torch.Tensor] = None,
        x_sar: Optional[torch.Tensor] = None,
        x_aux: Optional[torch.Tensor] = None,
    ) -> Dict[str, torch.Tensor]:
        if task_id in ("binary_change_detection", "xview2_building_damage_5", "second_semantic_change_6"):
            # Pairwise features explicitly preserve t1 and t2 states
            if x_opt.ndim != 5 or x_opt.shape[1] < 2:
                raise ValueError(f"Task {task_id} requires `(B, >=2, C, H, W)` tensor.")
            z1 = self.proj(self.spatial_encoder(x_opt[:, 0]))
            z2 = self.proj(self.spatial_encoder(x_opt[:, 1]))
            pair = torch.cat([z1, z2, torch.abs(z2 - z1)], dim=1)
            if task_id == "binary_change_detection":
                return {"logits": self.head_change_bin(pair).squeeze(1), "embeddings": z2}
            if task_id == "xview2_building_damage_5":
                diff_signed = z2 - z1
                pair_signed = torch.cat([z1, z2, diff_signed], dim=1)
                return {"logits": self.head_xview2_5(pair_signed), "embeddings": z2}
            return {
                "logits_t1": self.head_second_sem(z1),
                "logits_t2": self.head_second_sem(z2),
                "change_logits": self.head_change_bin(pair).squeeze(1),
                "embeddings": z2,
            }

        fused, _ = self.encode_temporal(x_opt, valid_mask=valid_mask, x_sar=x_sar, x_aux=x_aux)
        if task_id in ("landcover_worldcover_6", "multisensor_sar_optical_lc"):
            return {"logits": self.head_landcover_6(fused), "embeddings": fused}
        if task_id == "bigearthnet_multilabel_19":
            pooled = fused.mean(dim=(-2, -1))
            return {"logits": self.head_ben19(pooled), "embeddings": fused}
        if task_id == "spacenet_building_extraction":
            return {"logits": self.head_building(fused).squeeze(1), "embeddings": fused}
        if task_id == "spacenet_road_extraction":
            return {"logits": self.head_road(fused).squeeze(1), "embeddings": fused}
        raise KeyError(f"Unsupported task_id in GeoShiftMultiTaskNet: {task_id}")
