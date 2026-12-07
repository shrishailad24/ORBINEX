"""Multi-scale mask-aware 2D spatial encoder for multispectral satellite frames."""

from __future__ import annotations

from typing import Optional

import torch
import torch.nn as nn
import torch.nn.functional as F


class MultiScaleSpatialEncoder(nn.Module):
    """Extracts boundary-preserving multi-scale spatial & pixel-spectral features per frame `(B*T, C, H, W)`."""

    def __init__(self, in_channels: int = 6, hidden_dim: int = 64, dropout_rate: float = 0.2) -> None:
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv2d(in_channels, hidden_dim, kernel_size=3, padding=1, bias=False),
            nn.BatchNorm2d(hidden_dim),
            nn.GELU(),
        )
        # Sharp 1x1 pixel-wise spectral residual branch so spatial convolutions never blur class boundaries
        self.spectral_skip = nn.Sequential(
            nn.Conv2d(in_channels, hidden_dim, kernel_size=1, bias=False),
            nn.BatchNorm2d(hidden_dim),
            nn.GELU(),
        )
        # Parallel local (3x3) + context (dilated 3x3) branches
        half = hidden_dim // 2
        self.branch_local = nn.Sequential(
            nn.Conv2d(hidden_dim, half, kernel_size=3, padding=1, bias=False),
            nn.BatchNorm2d(half),
            nn.GELU(),
        )
        self.branch_context = nn.Sequential(
            nn.Conv2d(hidden_dim, half, kernel_size=3, padding=2, dilation=2, bias=False),
            nn.BatchNorm2d(half),
            nn.GELU(),
        )
        self.fuse = nn.Sequential(
            nn.Conv2d(hidden_dim, hidden_dim, kernel_size=1, bias=False),
            nn.BatchNorm2d(hidden_dim),
            nn.GELU(),
        )
        self.drop = nn.Dropout2d(p=max(0.0, min(0.5, dropout_rate * 0.5)))

    def forward(self, x: torch.Tensor, valid_mask: Optional[torch.Tensor] = None) -> torch.Tensor:
        """Args: x `(N, C, H, W)`, optional `valid_mask (N, H, W)`."""
        if valid_mask is not None:
            x = x * valid_mask.unsqueeze(1).float()
        s = self.stem(x) + self.spectral_skip(x)
        h = torch.cat([self.branch_local(s), self.branch_context(s)], dim=1)
        out = s + self.fuse(h)
        out = self.drop(out)
        if valid_mask is not None:
            out = out * valid_mask.unsqueeze(1).float()
        return out
