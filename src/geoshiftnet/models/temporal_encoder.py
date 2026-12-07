"""Mask-aware temporal attention encoder over irregular satellite acquisition series."""

from __future__ import annotations

import math
from typing import Optional

import torch
import torch.nn as nn


class TemporalAttentionEncoder(nn.Module):
    """Learns phenology- and cloud-gap-aware temporal representations across `(B, T, D, H, W)`."""

    def __init__(self, hidden_dim: int = 64, num_heads: int = 4, dropout_rate: float = 0.15) -> None:
        super().__init__()
        self.hidden_dim = hidden_dim
        self.num_heads = num_heads
        self.attn_layer = nn.TransformerEncoderLayer(
            d_model=hidden_dim,
            nhead=num_heads,
            dim_feedforward=hidden_dim * 2,
            dropout=dropout_rate,
            activation="gelu",
            batch_first=True,
        )
        self.norm = nn.LayerNorm(hidden_dim)

    @staticmethod
    def _sinusoidal_pos(t_len: int, dim: int, device: torch.device, dtype: torch.dtype) -> torch.Tensor:
        pos = torch.arange(t_len, device=device, dtype=dtype).unsqueeze(1)
        div = torch.exp(torch.arange(0, dim, 2, device=device, dtype=dtype) * (-math.log(10000.0) / dim))
        pe = torch.zeros(t_len, dim, device=device, dtype=dtype)
        pe[:, 0::2] = torch.sin(pos * div)
        pe[:, 1::2] = torch.cos(pos * div[: pe[:, 1::2].shape[1]])
        return pe.unsqueeze(0)  # (1, T, D)

    def forward(
        self,
        seq_features: torch.Tensor,
        valid_mask: Optional[torch.Tensor] = None,
    ) -> torch.Tensor:
        """Args:
            seq_features: `(B, T, D, H, W)`
            valid_mask: `(B, T, H, W)` bool (True = valid unmasked observation)
        Returns:
            pooled: `(B, D, H, W)` temporally fused embedding
        """
        b, t, d, h, w = seq_features.shape
        tokens = seq_features.permute(0, 3, 4, 1, 2).reshape(b * h * w, t, d)
        pe = self._sinusoidal_pos(t, d, tokens.device, tokens.dtype)
        tokens = tokens + pe

        if valid_mask is not None:
            m = valid_mask.permute(0, 2, 3, 1).reshape(b * h * w, t).bool()
            all_invalid = ~m.any(dim=1)
            safe_m = m.clone()
            if all_invalid.any():
                safe_m[all_invalid, 0] = True
            pad_mask = ~safe_m
        else:
            pad_mask = None
            m = None

        encoded = self.attn_layer(tokens, src_key_padding_mask=pad_mask)
        encoded = self.norm(encoded)

        if m is not None:
            weights = safe_m.unsqueeze(-1).float()
            pooled = (encoded * weights).sum(dim=1) / weights.sum(dim=1).clamp(min=1.0)
            # Zero out pixels that had zero valid frames across all T timestamps
            if all_invalid.any():
                pooled = torch.where(all_invalid.unsqueeze(-1), torch.zeros_like(pooled), pooled)
        else:
            pooled = encoded.mean(dim=1)

        return pooled.reshape(b, h, w, d).permute(0, 3, 1, 2)
