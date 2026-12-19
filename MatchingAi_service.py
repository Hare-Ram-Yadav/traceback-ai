import json
import sys
from pathlib import Path

from image_hash_service import analyze_image


module_path = Path(__file__).resolve().parent / "MatchingAi"
namespace = {}
exec(compile(module_path.read_text(encoding="utf-8"), str(module_path), "exec"), namespace)
TraceBackMatcher = namespace["TraceBackMatcher"]


def handle_payload(payload: dict) -> dict:
    action = payload.get("action", "match")
    if action == "image_hash":
        image_path = payload.get("path", "")
        if not image_path:
            return {"imageHash": "", "imageEmbedding": [], "error": "Missing image path"}
        return analyze_image(image_path)

    lost_reports = payload.get("lostReports", [])
    found_reports = payload.get("foundReports", [])
    threshold = payload.get("threshold", 0.60)
    matcher = TraceBackMatcher(threshold=threshold)
    return matcher.find_pair_matches(lost_reports, found_reports, limit=10)


if "--server" in sys.argv:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            req_id = payload.get("requestId")
            result = handle_payload(payload)
            sys.stdout.write(json.dumps({"requestId": req_id, "ok": True, "data": result}) + "\n")
            sys.stdout.flush()
        except Exception as error:
            sys.stdout.write(json.dumps({"requestId": req_id, "ok": False, "error": str(error)}) + "\n")
            sys.stdout.flush()
else:
    payload = json.load(sys.stdin)
    print(json.dumps(handle_payload(payload)))
