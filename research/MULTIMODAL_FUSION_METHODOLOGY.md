# GeoShiftNet — Multi-Modal Fusion Methodology

This note complements `MULTI_DATASET_TRAINING_METHODOLOGY.md` for deliverables tracking (architecture equations, resolution boundaries, and live stream isolation):

1. **Modality Gate Equation:**
   Given optical latent feature map `F_opt` (`B × 32 × H × W`) and Sentinel-1 C-SAR latent map `F_sar`:
   - `alpha = sigmoid(Conv_1x1([F_opt ; F_sar]))`
   - `F_fused = F_opt + alpha * (F_sar - F_opt)`
   This design degrades gracefully to pure optical features whenever `x_sar` is `None` (SpaceNet, BigEarthNet, xView2, OSCD), avoiding zero-channel input bias.
2. **Terrain & Hydrology Residual Context:**
   Normalized `Copernicus GLO-30` DEM (`z`-scored per AOI envelope) and `JRC Global Surface Water` occurrence (`occurrence / 100.0`) enter exclusively through `TerrainAuxEncoder` with learned amplitude `tanh(gamma)` (`init 0.15`), ensuring spectral normalization `fit_channel_stats` remains strictly optical and uncorrupted.
3. **Real-Time Alert Streams vs. Training Tensors:**
   Live streams (`GDACS GeoRSS XML`, `NASA FIRMS 24h CSV`) are timestamped, coordinate-validated (`EPSG:4326`), SHA-256 hashed, and exposed to ORBINEX situational overlays — never converted into pseudo-labeled classification targets.
