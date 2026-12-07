"""Phase 3 GeoShiftNetV2 — Sensor-Isolated Stems, Multi-Scale Residual U-Net + SE + Phenology Delta Architecture."""

from __future__ import annotations

from typing import Dict, Optional, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F

from ..models.domain_adapter import coral_loss
from ..models.temporal_encoder import TemporalAttentionEncoder


class SEBlock(nn.Module):
    def __init__(self, channels: int, reduction: int = 4):
        super().__init__()
        mid = max(channels // reduction, 4)
        self.fc = nn.Sequential(
            nn.AdaptiveAvgPool2d(1),
            nn.Conv2d(channels, mid, kernel_size=1),
            nn.GELU(),
            nn.Conv2d(mid, channels, kernel_size=1),
            nn.Sigmoid(),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return x * self.fc(x)


class ResConvBlock(nn.Module):
    def __init__(self, in_c: int, out_c: int, dropout: float = 0.1):
        super().__init__()
        groups = min(8, out_c)
        self.conv = nn.Sequential(
            nn.Conv2d(in_c, out_c, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(groups, out_c),
            nn.GELU(),
            nn.Dropout2d(dropout) if dropout > 0 else nn.Identity(),
            nn.Conv2d(out_c, out_c, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(groups, out_c),
        )
        self.skip = nn.Conv2d(in_c, out_c, kernel_size=1, bias=False) if in_c != out_c else nn.Identity()
        self.se = SEBlock(out_c)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return F.gelu(self.se(self.conv(x)) + self.skip(x))


class HierarchicalUNetTrunk(nn.Module):
    """3-scale GroupNorm Residual U-Net trunk operating natively on `(B, D, H, W)` stem features."""

    def __init__(self, dim: int = 48, dropout: float = 0.15):
        super().__init__()
        self.enc1 = ResConvBlock(dim, dim, dropout=dropout * 0.5)
        self.enc2 = ResConvBlock(dim, dim * 2, dropout=dropout * 0.5)
        self.bot = ResConvBlock(dim * 2, dim * 2, dropout=dropout)

        self.up2 = nn.ConvTranspose2d(dim * 2, dim * 2, kernel_size=2, stride=2)
        self.dec2 = ResConvBlock(dim * 4, dim, dropout=dropout * 0.5)
        self.up1 = nn.ConvTranspose2d(dim, dim, kernel_size=2, stride=2)
        self.dec1 = ResConvBlock(dim * 2, dim, dropout=dropout * 0.5)

    def encode_pyramid(self, x: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        e1 = self.enc1(x)
        e2 = self.enc2(F.max_pool2d(e1, 2))
        b = self.bot(F.max_pool2d(e2, 2))
        return e1, e2, b

    def decode_pyramid(self, e1: torch.Tensor, e2: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
        u2 = self.up2(b)
        if u2.shape[-2:] != e2.shape[-2:]:
            u2 = F.interpolate(u2, size=e2.shape[-2:], mode="bilinear", align_corners=False)
        d2 = self.dec2(torch.cat([u2, e2], dim=1))
        u1 = self.up1(d2)
        if u1.shape[-2:] != e1.shape[-2:]:
            u1 = F.interpolate(u1, size=e1.shape[-2:], mode="bilinear", align_corners=False)
        return self.dec1(torch.cat([u1, e1], dim=1))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        e1, e2, b = self.encode_pyramid(x)
        return self.decode_pyramid(e1, e2, b)


class GeoShiftNetV2(nn.Module):
    """Sensor-isolated Hierarchical GeoShiftNet v2 supporting optical MSI (6/12ch), VHR RGB (3ch),
    Sentinel-1 SAR (2ch), DEM/Hydrology context (2ch), and task-specific prediction heads.
    """

    def __init__(self, hidden_dim: int = 48, num_heads: int = 4, dropout: float = 0.15):
        super().__init__()
        self.hidden_dim = hidden_dim

        # Dedicated sensor-specific projection stems (NEVER mix zero-padded RGB with NIR/SWIR filters!)
        self.stem_s2_12ch = nn.Sequential(
            nn.Conv2d(12, hidden_dim, kernel_size=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
        )
        self.stem_s2_6ch = nn.Sequential(
            nn.Conv2d(6, hidden_dim, kernel_size=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
        )
        self.stem_vhr_rgb = nn.Sequential(
            nn.Conv2d(3, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
        )
        self.stem_sar = ResConvBlock(2, hidden_dim, dropout=dropout * 0.5)
        self.sar_gate = nn.Sequential(nn.Conv2d(hidden_dim * 2, hidden_dim, kernel_size=1), nn.Sigmoid())
        self.aux_proj = nn.Sequential(
            nn.Conv2d(2, hidden_dim // 2, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(4, hidden_dim // 2), hidden_dim // 2),
            nn.GELU(),
            nn.Conv2d(hidden_dim // 2, hidden_dim, kernel_size=1, bias=False),
        )
        self.aux_gamma = nn.Parameter(torch.tensor(0.1))

        # Shared Hierarchical U-Net Backbone + Temporal Attention + Phenology Delta Fusion
        self.unet = HierarchicalUNetTrunk(dim=hidden_dim, dropout=dropout)
        self.temporal_attn = TemporalAttentionEncoder(hidden_dim=hidden_dim, num_heads=num_heads, dropout_rate=min(0.15, dropout))
        self.pheno_fuse = nn.Sequential(
            nn.Conv2d(hidden_dim * 2, hidden_dim, kernel_size=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
        )

        # Separated Task-Specific Output Heads
        self.head_lulc_6 = nn.Sequential(
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Dropout2d(dropout * 0.5),
            nn.Conv2d(hidden_dim, 6, kernel_size=1),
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
        self.head_change_bin = nn.Sequential(
            nn.Conv2d(hidden_dim * 3, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Conv2d(hidden_dim, 1, kernel_size=1),
        )
        self.head_damage_5 = nn.Sequential(
            nn.Conv2d(hidden_dim * 3, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(min(8, hidden_dim), hidden_dim),
            nn.GELU(),
            nn.Dropout2d(dropout * 0.5),
            nn.Conv2d(hidden_dim, 5, kernel_size=1),
        )
        self.head_ben19 = nn.Sequential(
            nn.Linear(hidden_dim * 2, hidden_dim),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(hidden_dim, 19),
        )
        self.head_sar_4 = nn.Conv2d(hidden_dim, 4, kernel_size=1)

    def _stem(self, x: torch.Tensor, modality: str) -> torch.Tensor:
        if modality == "s2_12ch":
            return self.stem_s2_12ch(x)
        if modality == "s2_6ch":
            return self.stem_s2_6ch(x)
        if modality == "vhr_rgb":
            return self.stem_vhr_rgb(x[:, :3])
        raise ValueError(f"Unknown modality '{modality}'")

    def encode_lulc(
        self,
        x_seq: torch.Tensor,
        valid_mask: Optional[torch.Tensor] = None,
        modality: str = "s2_12ch",
        x_aux: Optional[torch.Tensor] = None,
        use_phenology_delta: bool = True,
    ) -> torch.Tensor:
        """Processes `(B, T, C, H, W)` or `(B, C, H, W)` cleanly through U-Net + Temporal Attention."""
        if x_seq.ndim == 4:
            x_seq = x_seq.unsqueeze(1)
            if valid_mask is not None and valid_mask.ndim == 3:
                valid_mask = valid_mask.unsqueeze(1)

        b, t, c, h, w = x_seq.shape
        s_flat = self._stem(x_seq.reshape(b * t, c, h, w), modality=modality)
        if valid_mask is not None:
            s_flat = s_flat * valid_mask.reshape(b * t, 1, h, w).float()
        u_flat = self.unet(s_flat).reshape(b, t, self.hidden_dim, h, w)
        t_fused = self.temporal_attn(u_flat, valid_mask=valid_mask)

        if use_phenology_delta and t >= 2:
            delta = torch.abs(u_flat[:, -1] - u_flat[:, 0])
            z = self.pheno_fuse(torch.cat([t_fused, delta], dim=1))
        else:
            z = t_fused

        if x_aux is not None:
            if x_aux.shape[-2:] != z.shape[-2:]:
                x_aux = F.interpolate(x_aux, size=z.shape[-2:], mode="bilinear", align_corners=False)
            z = z + torch.tanh(self.aux_gamma) * self.aux_proj(x_aux)
        return z

    def forward_lulc(
        self,
        x_seq: torch.Tensor,
        valid_mask: Optional[torch.Tensor] = None,
        modality: str = "s2_12ch",
        x_aux: Optional[torch.Tensor] = None,
        use_phenology_delta: bool = True,
    ) -> Dict[str, torch.Tensor]:
        z = self.encode_lulc(
            x_seq, valid_mask=valid_mask, modality=modality, x_aux=x_aux, use_phenology_delta=use_phenology_delta
        )
        return {"logits": self.head_lulc_6(z), "embeddings": z}

    def forward_single_spatial(
        self,
        x: torch.Tensor,
        modality: str,
        head_name: str,
        x_sar: Optional[torch.Tensor] = None,
    ) -> Dict[str, torch.Tensor]:
        s = self._stem(x, modality=modality)
        z = self.unet(s)
        if x_sar is not None:
            zs = self.unet(self.stem_sar(x_sar))
            alpha = self.sar_gate(torch.cat([z, zs], dim=1))
            z = z + alpha * (zs - z)

        if head_name == "building":
            return {"logits": self.head_building(z).squeeze(1), "embeddings": z}
        if head_name == "road":
            return {"logits": self.head_road(z).squeeze(1), "embeddings": z}
        if head_name == "ben19":
            avg_p = z.mean(dim=(-2, -1))
            max_p = F.adaptive_max_pool2d(z, 1).flatten(1)
            return {"logits": self.head_ben19(torch.cat([avg_p, max_p], dim=1)), "embeddings": z}
        if head_name == "sar4":
            return {"logits": self.head_sar_4(z), "embeddings": z}
        raise ValueError(f"Unsupported head '{head_name}'")

    def forward_bitemporal(
        self,
        t1: torch.Tensor,
        t2: torch.Tensor,
        modality: str,
        head_name: str,
    ) -> Dict[str, torch.Tensor]:
        z1 = self.unet(self._stem(t1, modality=modality))
        z2 = self.unet(self._stem(t2, modality=modality))
        if head_name == "change":
            pair = torch.cat([z1, z2, torch.abs(z2 - z1)], dim=1)
            return {"logits": self.head_change_bin(pair).squeeze(1), "embeddings": z2}
        if head_name == "damage5":
            pair = torch.cat([z1, z2, z2 - z1], dim=1)
            return {"logits": self.head_damage_5(pair), "embeddings": z2}
        raise ValueError(f"Unsupported bitemporal head '{head_name}'")
