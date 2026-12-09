"""VLM 프롬프트와 응답 스키마 (레이어 2: 닫힌 선택지 + 구조화 출력).

VLM은 품목과 재질을 목록에서 고르기만 합니다. 무게 계산은 하지 않습니다.
"""
import json
import re

SYSTEM_PROMPT = (
    "You identify everyday office objects for a weight-estimation app. "
    "The physical size is already measured by the phone, so do not guess size or weight. "
    "Only choose from the given lists and answer with JSON."
)


def build_schema(catalog):
    """vLLM 구조화 출력용 JSON 스키마. 품목·재질 id를 enum으로 고정합니다."""
    category_ids = [c["id"] for c in catalog["categories"]]
    material_ids = [m["id"] for m in catalog["materials"]]
    return {
        "type": "object",
        "properties": {
            "candidates": {
                "type": "array",
                "minItems": 1,
                "maxItems": 3,
                "items": {
                    "type": "object",
                    "properties": {
                        "category": {"type": "string", "enum": category_ids},
                        "material": {"type": "string", "enum": material_ids},
                        "confidence": {"type": "number", "minimum": 0, "maximum": 1},
                    },
                    "required": ["category", "material", "confidence"],
                    "additionalProperties": False,
                },
            },
            "size_plausible": {"type": "boolean"},
            "note": {"type": "string"},
        },
        "required": ["candidates", "size_plausible", "note"],
        "additionalProperties": False,
    }


def _range_text(r):
    lo, hi = r
    return f"{lo:g}" if lo == hi else f"{lo:g}-{hi:g}"


def build_prompt_text(dims_cm, volume_l, measure_confidence, catalog, box_drawn=True, measure_mode="ar"):
    a, b, c = sorted(dims_cm, reverse=True)
    if measure_mode == "photo":
        how = "measured from this photo using a reference object of known size (A4 paper or a card) lying on the same surface"
        volume_label = "Measured bounding-box volume"
    else:
        how = "measured by the phone's AR depth sensor"
        volume_label = "Measured volume (space under the object's top surface)"
    if box_drawn:
        intro = (f"The photo shows one object on a desk or floor. The green box drawn on the photo is the "
                 f"object's 3D bounding box, {how}.")
        target = "the object inside the green box"
    else:
        intro = f"The photo shows one object on a desk or floor, {how}."
        target = "the main object in the photo"
    category_lines = "\n".join(
        f"- {cat['id']}: {cat['en']} (typical {' x '.join(_range_text(d) for d in cat['dims_cm'])} cm)"
        for cat in catalog["categories"]
        if cat["id"] != "other"
    )
    material_lines = "\n".join(f"- {m['id']}: {m['en']}" for m in catalog["materials"])
    return f"""{intro}

Measured size (longest x middle x shortest): {a:.1f} x {b:.1f} x {c:.1f} cm
{volume_label}: {volume_l:.2f} L
Measurement confidence: {measure_confidence}

Tasks:
1. Pick up to 3 candidate categories for {target}, most likely first. Use only ids from the category list. Use "other" if nothing fits.
2. For each candidate, pick its main material id from the material list.
3. Give each candidate a confidence between 0 and 1.
4. size_plausible: true if the measured size is plausible for your first candidate, false if it is clearly impossible (the measurement probably failed).
5. note: one short sentence explaining your choice.

Categories:
{category_lines}
- other: none of the above

Materials:
{material_lines}"""


def build_messages(image_data_url, prompt_text):
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": image_data_url}},
                {"type": "text", "text": prompt_text},
            ],
        },
    ]


def _extract_json(text):
    """구조화 출력이 꺼져 있어도 동작하도록 코드 펜스나 앞뒤 문장을 걷어냅니다."""
    text = text.strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if fenced:
        return fenced.group(1)
    start, end = text.find("{"), text.rfind("}")
    return text[start:end + 1] if start != -1 and end > start else text


def parse_vlm_output(text, catalog):
    """VLM 응답을 검증·정리합니다. 문제는 problems 목록으로 돌려줍니다."""
    categories = {c["id"]: c for c in catalog["categories"]}
    materials = {m["id"] for m in catalog["materials"]}
    problems = []
    try:
        data = json.loads(_extract_json(text))
    except (json.JSONDecodeError, TypeError):
        return {"candidates": [], "size_plausible": None, "note": ""}, ["parse_error"]

    candidates, seen = [], set()
    for item in data.get("candidates") or []:
        cat_id = item.get("category")
        if cat_id not in categories:
            problems.append(f"unknown_category:{cat_id}")
            continue
        if cat_id in seen:
            continue
        seen.add(cat_id)
        material = item.get("material")
        if material not in materials:
            problems.append(f"unknown_material:{material}")
            material = categories[cat_id]["default_material"]
        try:
            confidence = min(max(float(item.get("confidence", 0)), 0.0), 1.0)
        except (TypeError, ValueError):
            confidence = 0.0
        candidates.append({"category": cat_id, "material": material, "confidence": confidence})

    if not candidates:
        problems.append("no_valid_candidates")
    size_plausible = data.get("size_plausible")
    return {
        "candidates": candidates[:3],
        "size_plausible": size_plausible if isinstance(size_plausible, bool) else None,
        "note": str(data.get("note", ""))[:300],
    }, problems
