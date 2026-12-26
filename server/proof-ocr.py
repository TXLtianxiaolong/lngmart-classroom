"""Local-only OCR helper. Read image bytes from stdin, emit one JSON object."""

import io
import json
import re
import sys
from decimal import Decimal

import numpy as np
from PIL import Image, ImageOps
from rapidocr_onnxruntime import RapidOCR


def extract(lines):
    text = "\n".join(lines)

    def find(pattern):
        match = re.search(pattern, text, flags=re.IGNORECASE)
        return match.group(1) if match else None

    def weight(label):
        match = re.search(
            label + r"\s*[:：]?\s*([\d,]+(?:\.\d+)?)\s*(公斤|千克|kg|吨|t)\b",
            text,
            flags=re.IGNORECASE,
        )
        if not match or not re.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?", match[1]):
            return None
        kg = Decimal(match[1].replace(",", "")) * (1000 if match[2].lower() in {"吨", "t"} else 1)
        return int(kg) if 0 < kg <= 1_000_000 and int(kg) == kg else None

    return {
        "ticket": find(r"(?:磅单号|单据号|编号|单号)\s*[:：]?\s*([A-Za-z0-9-]{3,40})"),
        "plate": find(r"车(?:牌号?|号)\s*[:：]?\s*([\u4e00-\u9fff]?[A-Za-z0-9-]{5,12})"),
        "time": find(r"(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s*\d{1,2}:\d\d(?::\d\d)?)"),
        "grossKg": weight("毛重"),
        "tareKg": weight("皮重"),
        "netKg": weight("净重"),
        "text": text[:2400],
    }


if __name__ == "__main__":
    with Image.open(io.BytesIO(sys.stdin.buffer.read())) as source:
        if source.width * source.height > 12_000_000:
            raise ValueError("oversize")
        image = ImageOps.exif_transpose(source).convert("RGB")
    image.thumbnail((1800, 1800))
    # Avoid extreme aspect ratios before the detector normalizes the short side.
    if min(image.size) < 32 or max(image.size) > min(image.size) * 5:
        raise ValueError("invalid aspect")
    boxes, _ = RapidOCR()(np.asarray(image)[:, :, ::-1].copy())
    print(json.dumps(extract([box[1] for box in boxes or []]), ensure_ascii=True))
