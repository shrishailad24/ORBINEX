# ORBINEX AI — Production Environment Specification

*(Secret values are never stored or committed. Set optional API keys exclusively in Render's Environment settings.)*

---

## 1. Service: `orbinex` (Unified Next.js + Python Web Service)

| Variable | Required | Configured Value in `render.yaml` | Purpose |
|---|---|---|---|
| `NODE_ENV` | Yes | `production` | Enables Next.js production runtime |
| `HOSTNAME` | Yes | `0.0.0.0` | Binds standalone server to all interfaces |
| `PORT` | Yes | `3000` | Matches `EXPOSE 3000` in `Dockerfile` |
| `NODE_OPTIONS` | Recommended | `--dns-result-order=ipv4first` | Avoids IPv6 DNS timeouts against upstream feeds |
| `INTEL_URL` | Optional | `sync: false` | Optional external `intel/` sidecar URL for `/api/entity/expand` |
| `SCANNER_URL` | Optional | `sync: false` | External RECON scanner backend (`/api/osint/*` returns `503` if unset) |
| `SCANNER_KEY` | Optional | `sync: false` | Shared secret for external RECON scanner |
| `SHODAN_API_KEY` | Optional | `sync: false` | Shodan enrichment (keyless InternetDB fallback works without it) |
| `CLOUDFLARE_API_TOKEN` | Optional | `sync: false` | Cloudflare Radar layers |
| `FIRMS_API_KEY` | Optional | `sync: false` | NASA FIRMS higher rate limits |
| `OPENSKY_CLIENT_ID` | Optional | `sync: false` | OpenSky OAuth2 aviation feed |
| `OPENSKY_CLIENT_SECRET` | Optional | `sync: false` | OpenSky OAuth2 secret |
| `N2YO_API_KEY` | Optional | `sync: false` | N2YO satellite tracking |
| `AIS_API_KEY` | Optional | `sync: false` | aisstream.io maritime AIS |

---

## 2. Storage & Build Context Notes

- **Ephemeral vs. Persistent Disk:** Render's container filesystem is ephemeral by default. Cached satellite PNGs (`.cache/satellite-processed/`), dataset manifests (`.cache/orbinex-data/manifest.json`), alert logs (`alerts.jsonl`), and audit logs (`audit.jsonl`) do not survive container restarts unless a Render Persistent Disk is mounted at `/app/.cache`.
- **Docker Exclusions (`.dockerignore`):** `.env*`, `.git`, `node_modules`, `.next`, `.next-*`, `.cache`, `scratch`, `runs`, `submission`, `data`, `models`, `*.pt`, `*.pth`, `*.ckpt`, `*.zip`, `*.tif`, `*.tiff`, `*.jp2`, and `*.npz` are excluded from the build context.
