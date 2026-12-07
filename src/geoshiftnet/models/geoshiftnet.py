"""GeoShiftNet: Hybrid Spatial-Temporal Domain-Adaptive Geospatial Learning Network."""

from __future__ import annotations

from typing import Dict, Optional

import numpy as np
import torch
import torch.nn as nn

from .domain_adapter import ClassConditionalDomainAdapter
from .spatial_encoder import MultiScaleSpatialEncoder
from .temporal_encoder import TemporalAttentionEncoder


class GeoShiftNet(nn.Module):
    """Unified multi-source spatial-temporal encoder + domain adapter + uncertainty head."""

    def __init__(
        self,
        in_channels: int = 6,
        hidden_dim: int = 64,
        num_classes: int = 6,
        dropout_rate: float = 0.2,
        use_temporal: bool = True,
        domain_mode: str = "class_coral",
    ) -> None:
        super().__init__()
        self.in_channels = in_channels
        self.hidden_dim = hidden_dim
        self.num_classes = num_classes
        self.use_temporal = use_temporal

        self.register_buffer("input_mean", torch.zeros(1, 1, in_channels, 1, 1))
        self.register_buffer("input_std", torch.ones(1, 1, in_channels, 1, 1))
        self.spatial_encoder = MultiScaleSpatialEncoder(
            in_channels=in_channels,
            hidden_dim=hidden_dim,
            dropout_rate=dropout_rate,
        )
        self.temporal_encoder = TemporalAttentionEncoder(
            hidden_dim=hidden_dim,
            num_heads=4,
            dropout_rate=dropout_rate,
        )
        self.domain_adapter = ClassConditionalDomainAdapter(
            num_classes=num_classes,
            mode=domain_mode,
        )
        self.head_drop = nn.Dropout2d(p=dropout_rate)
        self.classifier = nn.Conv2d(hidden_dim, num_classes, kernel_size=1)

    def set_normalization(self, mean: np.ndarray, std: np.ndarray) -> None:
        """Stores training-split per-channel z-score statistics inside model buffers."""
        m_t = torch.as_tensor(mean, dtype=torch.float32, device=self.input_mean.device).reshape(1, 1, -1, 1, 1)
        s_t = torch.as_tensor(std, dtype=torch.float32, device=self.input_std.device).clamp(min=1e-6).reshape(1, 1, -1, 1, 1)
        self.input_mean.copy_(m_t)
        self.input_std.copy_(s_t)

    def encode(self, x: torch.Tensor, valid_mask: Optional[torch.Tensor] = None) -> torch.Tensor:
        """Encodes `(B, T, C, H, W)` or `(B, C, H, W)` into `(B, D, H, W)` latent embeddings."""
        if x.ndim == 4:
            x = x.unsqueeze(1)
            if valid_mask is not None and valid_mask.ndim == 3:
                valid_mask = valid_mask.unsqueeze(1)

        x = (x - self.input_mean) / self.input_std
        if valid_mask is not None:
            x = x * valid_mask.unsqueeze(2).float()

        b, t, c, h, w = x.shape
        x_flat = x.reshape(b * t, c, h, w)
        m_flat = valid_mask.reshape(b * t, h, w) if valid_mask is not None else None
        spatial_seq = self.spatial_encoder(x_flat, m_flat).reshape(b, t, self.hidden_dim, h, w)

        if self.use_temporal and t > 1:
            return self.temporal_encoder(spatial_seq, valid_mask)

        if valid_mask is not None:
            w_m = valid_mask.unsqueeze(2).float()
            return (spatial_seq * w_m).sum(dim=1) / w_m.sum(dim=1).clamp(min=1.0)
        return spatial_seq.mean(dim=1)

    def forward(
        self,
        x: torch.Tensor,
        valid_mask: Optional[torch.Tensor] = None,
    ) -> Dict[str, torch.Tensor]:
        emb = self.encode(x, valid_mask)
        logits = self.classifier(self.head_drop(emb))
        return {"logits": logits, "embeddings": emb}

    def get_feature_importance(self) -> np.ndarray:
        """Extracts L2 norm importance per latent channel from classification head weights `(C, D, 1, 1)`."""
        w = self.classifier.weight.detach().cpu().numpy().squeeze(-1).squeeze(-1)  # (C, D)
        return np.linalg.norm(w, axis=0).astype(np.float32)
