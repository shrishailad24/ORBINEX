"""Task-specific losses and comprehensive evaluation metrics across all 7 multimodal pipelines."""

from __future__ import annotations

from typing import Any, Dict, List

import numpy as np
import torch
import torch.nn.functional as F
from sklearn.metrics import average_precision_score, confusion_matrix, f1_score, precision_score, recall_score

from .ontology import IGNORE_INDEX


def dice_binary_loss(logits: torch.Tensor, target: torch.Tensor, valid: Optional[torch.Tensor] = None, smooth: float = 1e-5) -> torch.Tensor:
    probs = torch.sigmoid(logits)
    if valid is not None:
        probs = probs * valid.float()
        target = target.float() * valid.float()
    else:
        target = target.float()
    inter = (probs * target).sum()
    denom = probs.sum() + target.sum() + smooth
    return 1.0 - (2.0 * inter + smooth) / denom


def compute_multitask_loss(
    task_id: str,
    outputs: Dict[str, torch.Tensor],
    target: torch.Tensor,
    valid_mask: Optional[torch.Tensor] = None,
) -> torch.Tensor:
    """Routes strictly to task-appropriate loss functions, masking IGNORE_INDEX=-1 cleanly."""
    if task_id in ("landcover_worldcover_6", "multisensor_sar_optical_lc"):
        logits = outputs["logits"]
        tgt = target.long()
        if valid_mask is not None:
            vm = valid_mask if valid_mask.ndim == 3 else valid_mask.any(dim=1)
            tgt = tgt.masked_fill(~vm, IGNORE_INDEX)
        ce = F.cross_entropy(logits, tgt, ignore_index=IGNORE_INDEX)
        return ce

    if task_id == "bigearthnet_multilabel_19":
        return F.binary_cross_entropy_with_logits(outputs["logits"], target.float())

    if task_id in ("binary_change_detection", "spacenet_building_extraction", "spacenet_road_extraction"):
        logits = outputs["logits"]
        tgt = target.float()
        # Account for severe foreground sparsity on change/building/road masks
        pos_cnt = float((tgt > 0.5).sum().item())
        neg_cnt = float((tgt <= 0.5).sum().item())
        pw = torch.tensor([min(max(neg_cnt / max(pos_cnt, 1.0), 1.0), 12.0)], device=logits.device)
        bce = F.binary_cross_entropy_with_logits(logits, tgt, pos_weight=pw)
        return 0.65 * bce + 0.35 * dice_binary_loss(logits, tgt)

    if task_id == "xview2_building_damage_5":
        logits = outputs["logits"]
        tgt = target.long()
        # Inverse log-frequency weights emphasize minor/major/destroyed building damage classes
        weights = torch.tensor([0.25, 1.0, 2.5, 3.0, 3.0], device=logits.device)
        ce = F.cross_entropy(logits, tgt, weight=weights, ignore_index=IGNORE_INDEX, reduction="none")
        pt = torch.exp(-ce)
        focal = ((1.0 - pt) ** 1.5) * ce
        return focal.mean()

    if task_id == "second_semantic_change_6":
        l1 = F.cross_entropy(outputs["logits_t1"], target[:, 0].long(), ignore_index=IGNORE_INDEX)
        l2 = F.cross_entropy(outputs["logits_t2"], target[:, 1].long(), ignore_index=IGNORE_INDEX)
        chg_tgt = (target[:, 0] != target[:, 1]).float()
        lchg = 0.65 * F.binary_cross_entropy_with_logits(outputs["change_logits"], chg_tgt) + 0.35 * dice_binary_loss(outputs["change_logits"], chg_tgt)
        return 0.5 * (l1 + l2) + 0.5 * lchg

    raise KeyError(f"Unsupported task loss: {task_id}")


def evaluate_task_predictions(task_id: str, logits: np.ndarray, targets: np.ndarray) -> Dict[str, Any]:
    """Computes strictly task-authentic metrics without collapsing incompatible metrics."""
    if task_id in ("binary_change_detection", "spacenet_building_extraction", "spacenet_road_extraction"):
        probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
        preds = (probs >= 0.5).astype(np.uint8).ravel()
        yt = (targets > 0.5).astype(np.uint8).ravel()
        tp = int(np.sum((preds == 1) & (yt == 1)))
        fp = int(np.sum((preds == 1) & (yt == 0)))
        fn = int(np.sum((preds == 0) & (yt == 1)))
        tn = int(np.sum((preds == 0) & (yt == 0)))
        prec = tp / max(tp + fp, 1)
        rec = tp / max(tp + fn, 1)
        f1 = (2.0 * prec * rec) / max(prec + rec, 1e-8)
        iou = tp / max(tp + fp + fn, 1)
        false_change_rate = fp / max(fp + tn, 1)
        return {
            "task_id": task_id,
            "precision": round(float(prec), 4),
            "recall": round(float(rec), 4),
            "f1_dice": round(float(f1), 4),
            "iou": round(float(iou), 4),
            "false_positive_rate": round(float(false_change_rate), 4),
            "overall_accuracy": round(float((tp + tn) / max(len(yt), 1)), 4),
            "pos_pixels": int(tp + fn),
        }

    if task_id == "bigearthnet_multilabel_19":
        probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
        preds = (probs >= 0.5).astype(np.int32)
        yt = targets.astype(np.int32)
        # Only compute mAP on classes with positive support in targets
        aps: List[float] = []
        for c in range(yt.shape[1]):
            if np.any(yt[:, c] > 0) and np.any(yt[:, c] == 0):
                aps.append(float(average_precision_score(yt[:, c], probs[:, c])))
        return {
            "task_id": task_id,
            "micro_f1": round(float(f1_score(yt, preds, average="micro", zero_division=0)), 4),
            "macro_f1": round(float(f1_score(yt, preds, average="macro", zero_division=0)), 4),
            "mean_ap": round(float(np.mean(aps)) if aps else 0.0, 4),
            "evaluated_classes_with_support": len(aps),
            "samples": int(len(yt)),
        }

    # Multi-class segmentation (`xview2_building_damage_5`, `landcover_worldcover_6`, `multisensor_sar_optical_lc`)
    preds = np.argmax(logits, axis=1).ravel()
    yt = targets.ravel()
    keep = yt >= 0
    preds, yt = preds[keep], yt[keep]
    labels_present = sorted(set(int(x) for x in np.unique(yt)))
    f1s = f1_score(yt, preds, labels=labels_present, average=None, zero_division=0)
    ious: Dict[str, float] = {}
    for cls_id in labels_present:
        inter = int(np.sum((preds == cls_id) & (yt == cls_id)))
        uni = int(np.sum((preds == cls_id) | (yt == cls_id)))
        ious[f"class_{cls_id}"] = round(inter / max(uni, 1), 4)
    cm = confusion_matrix(yt, preds, labels=labels_present).tolist()
    return {
        "task_id": task_id,
        "overall_accuracy": round(float(np.mean(preds == yt)) if len(yt) else 0.0, 4),
        "macro_precision": round(float(precision_score(yt, preds, labels=labels_present, average="macro", zero_division=0)), 4),
        "macro_recall": round(float(recall_score(yt, preds, labels=labels_present, average="macro", zero_division=0)), 4),
        "macro_f1": round(float(np.mean(f1s)) if len(f1s) else 0.0, 4),
        "per_class_f1": {f"class_{c}": round(float(v), 4) for c, v in zip(labels_present, f1s)},
        "per_class_iou": ious,
        "mean_iou": round(float(np.mean(list(ious.values()))) if ious else 0.0, 4),
        "confusion_matrix": cm,
        "valid_pixels": int(len(yt)),
    }
