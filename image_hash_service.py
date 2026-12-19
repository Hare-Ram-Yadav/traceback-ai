import json
import math
import sys

import numpy as np
from PIL import Image, ImageFilter, ImageOps


def difference_hash(image: Image.Image, size: int = 8) -> str:
    grayscale = ImageOps.fit(image.convert("L"), (size + 1, size), method=Image.Resampling.LANCZOS)
    if hasattr(grayscale, "get_flattened_data"):
        pixels = list(grayscale.get_flattened_data())
    else:
        pixels = list(grayscale.getdata())

    bits = []
    width = size + 1
    for row in range(size):
        start = row * width
        for column in range(size):
            bits.append("1" if pixels[start + column] > pixels[start + column + 1] else "0")

    return f"{int(''.join(bits), 2):016x}"


def compute_cv_embedding(image: Image.Image) -> list[float]:
    """
    Extract a compact, deterministic computer-vision feature embedding:
    - Achromatic-aware, center-weighted HSV histogram (6 grayscale bins + 24 chromatic bins = 30 dims)
    - 3x3 spatial grid mean RGB color descriptors (27 dims)
    - 8-bin Sobel-like gradient orientation histogram on 64x64 grayscale (8 dims)
    Total: 65-dimensional L2-normalized embedding vector.
    """
    rgb = ImageOps.fit(image.convert("RGB"), (96, 96), method=Image.Resampling.LANCZOS)
    hsv_arr = np.asarray(rgb.convert("HSV"), dtype=np.float32)

    # Center pixels receive higher weight because subjects in lost/found photos are centered.
    y_idx, x_idx = np.ogrid[:96, :96]
    dist = np.sqrt(((y_idx - 47.5) / 48.0) ** 2 + ((x_idx - 47.5) / 48.0) ** 2)
    spatial_weights = np.where(dist <= 0.65, 2.0, 0.7).astype(np.float32).ravel()

    h = hsv_arr[:, :, 0].ravel()
    s = hsv_arr[:, :, 1].ravel()
    v = hsv_arr[:, :, 2].ravel()

    achromatic = s < 35.0
    hist = np.zeros(30, dtype=np.float32)

    # 6 grayscale bins (black -> dark gray -> mid gray -> light gray -> white), soft-smoothed across neighbors
    if np.any(achromatic):
        gray_bins = np.minimum(5, (v[achromatic] * 6.0 / 256.0).astype(np.int32))
        raw_gray = np.bincount(gray_bins, weights=spatial_weights[achromatic], minlength=6).astype(np.float32)
        smoothed_gray = np.convolve(raw_gray, [0.25, 0.5, 0.25], mode="same")
        hist[:6] = smoothed_gray

    # 24 chromatic bins: 6 Hue x 2 Saturation x 2 Value, circularly soft-smoothed across Hue
    chromatic = ~achromatic
    if np.any(chromatic):
        h_bin = np.minimum(5, (h[chromatic] * 6.0 / 256.0).astype(np.int32))
        s_bin = np.where(s[chromatic] >= 140.0, 1, 0)
        v_bin = np.where(v[chromatic] >= 128.0, 1, 0)
        c_bins = h_bin * 4 + s_bin * 2 + v_bin
        raw_chroma = np.bincount(c_bins, weights=spatial_weights[chromatic], minlength=24).astype(np.float32).reshape(6, 4)
        smoothed_chroma = (
            0.6 * raw_chroma
            + 0.2 * np.roll(raw_chroma, 1, axis=0)
            + 0.2 * np.roll(raw_chroma, -1, axis=0)
        )
        hist[6:] = smoothed_chroma.ravel()

    hist_sum = float(hist.sum())
    if hist_sum > 0:
        hist /= hist_sum

    # 3x3 spatial grid mean RGB (normalized to [0, 1])
    rgb_arr = np.asarray(rgb, dtype=np.float32) / 255.0
    spatial_means = []
    step = 32
    for row in range(3):
        for col in range(3):
            patch = rgb_arr[row * step:(row + 1) * step, col * step:(col + 1) * step]
            spatial_means.extend(patch.mean(axis=(0, 1)).tolist())
    spatial_vec = np.asarray(spatial_means, dtype=np.float32)
    spatial_norm = float(np.linalg.norm(spatial_vec))
    if spatial_norm > 0:
        spatial_vec /= spatial_norm

    # Edge orientation histogram on 64x64 smoothed grayscale
    gray = ImageOps.fit(image.convert("L"), (64, 64), method=Image.Resampling.LANCZOS)
    gray = gray.filter(ImageFilter.GaussianBlur(radius=0.8))
    g_arr = np.asarray(gray, dtype=np.float32) / 255.0
    gx = np.zeros_like(g_arr)
    gy = np.zeros_like(g_arr)
    gx[:, 1:-1] = g_arr[:, 2:] - g_arr[:, :-2]
    gy[1:-1, :] = g_arr[2:, :] - g_arr[:-2, :]
    magnitude = np.hypot(gx, gy)
    angle = (np.arctan2(gy, gx) + math.pi) * (8.0 / (2.0 * math.pi))
    orient_bins = np.minimum(7, np.floor(angle).astype(np.int32))
    edge_hist = np.bincount(orient_bins.ravel(), weights=magnitude.ravel(), minlength=8).astype(np.float32)
    edge_sum = float(edge_hist.sum())
    if edge_sum > 0:
        edge_hist /= edge_sum

    combined = np.concatenate([
        hist * 1.6,
        spatial_vec * 0.7,
        edge_hist * 0.7,
    ])
    norm = float(np.linalg.norm(combined))
    if norm > 0:
        combined /= norm

    return [round(float(x), 6) for x in combined.tolist()]


def analyze_image(image_path: str) -> dict:
    with Image.open(image_path) as image:
        image_format = (image.format or "").upper()
        width, height = image.size
        if image_format not in {"JPEG", "PNG", "WEBP"}:
            raise ValueError("Unsupported image format")
        if width * height > 40_000_000:
            raise ValueError("Image dimensions are too large")
        normalized = ImageOps.exif_transpose(image)
        img_hash = difference_hash(normalized)
        embedding = compute_cv_embedding(normalized)
        return {
            "imageHash": img_hash,
            "imageEmbedding": embedding,
            "format": image_format,
            "width": width,
            "height": height,
        }


if __name__ == "__main__":
    try:
        print(json.dumps(analyze_image(sys.argv[1])))
    except Exception as error:
        print(json.dumps({"imageHash": "", "imageEmbedding": [], "error": str(error)}))
