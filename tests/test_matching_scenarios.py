import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image, ImageDraw
import image_hash_service as ihs


module_path = Path(__file__).resolve().parents[1] / "MatchingAi"
namespace = {}
exec(compile(module_path.read_text(encoding="utf-8"), str(module_path), "exec"), namespace)
TraceBackMatcher = namespace["TraceBackMatcher"]


matcher = TraceBackMatcher(threshold=0.60)


def result(lost, found):
    return matcher.score_pair(lost, found).as_dict()


strong_lost = {
    "id": "lost-strong",
    "item_name": "Apple iPhone 15",
    "category": "phone",
    "description": "Black Apple iPhone with cracked corner, blue case",
    "brand": "Apple",
    "color": "black",
    "location": "Central Park",
    "date": "2026-12-10",
}
strong_found = {
    "id": "found-strong",
    "item_name": "Apple iPhone 15",
    "category": "phone",
    "description": "Black Apple iPhone with cracked corner, blue case",
    "brand": "Apple",
    "color": "black",
    "location": "Central Park",
    "date": "2026-12-10",
}

category_lost = {
    "id": "lost-category",
    "item_name": "Leather purse",
    "category": "wallet",
    "description": "Small brown card holder with red zipper",
    "brand": "",
    "color": "brown",
    "location": "Airport Terminal 1",
    "date": "2026-12-10",
}
category_found = {
    "id": "found-category",
    "item_name": "Card holder",
    "category": "wallet",
    "description": "Small brown card holder with red zipper",
    "brand": "",
    "color": "brown",
    "location": "Airport Terminal 1",
    "date": "2026-12-10",
}

plural_synonym_lost = {
    "id": "lost-backpack-syn",
    "item_name": "Black laptop backpack",
    "category": "Bags",
    "description": "Black rucksack with padded laptop sleeve and front zip pocket",
    "brand": "The North Face",
    "color": "navy",
    "location": "Central Library 2nd Floor",
    "date": "2026-12-10",
}
plural_synonym_found = {
    "id": "found-backpack-syn",
    "item_name": "Dark backpack",
    "category": "backpack",
    "description": "Black daypack with notebook compartment and front zipper",
    "brand": "North Face",
    "color": "blue",
    "location": "Central Library",
    "date": "2026-12-11",
}

description_lost = {
    "id": "lost-description",
    "item_name": "Laptop backpack",
    "category": "bag",
    "description": "Large gray backpack with laptop sleeve and red zipper",
    "brand": "Samsonite",
    "color": "gray",
    "location": "Central Station",
    "date": "2026-12-10",
}
description_same_color = dict(description_lost, id="found-same")
description_diff_color = dict(description_lost, id="found-red", color="red")

location_lost = dict(description_lost, id="lost-location", location="Central Station")
location_near = dict(description_lost, id="found-near", location="Central Station")
location_distant = dict(description_lost, id="found-distant", location="Dubai Mall")

different_lost = {
    "id": "lost-different",
    "item_name": "Office keys",
    "category": "keys",
    "description": "Silver office keychain with green tag",
    "brand": "",
    "color": "silver",
    "location": "Library",
    "date": "2026-12-10",
}
different_found = {
    "id": "found-different",
    "item_name": "Running shoes",
    "category": "footwear",
    "description": "Blue running shoes, size forty",
    "brand": "Nike",
    "color": "blue",
    "location": "Beach",
    "date": "2026-12-01",
}

missing_lost = {"id": "lost-missing", "item_name": "", "category": "", "description": "", "brand": "", "color": "", "location": "", "date": ""}
missing_found = {"id": "found-missing", "item_name": "", "category": "", "description": "", "brand": "", "color": "", "location": "", "date": ""}


with tempfile.TemporaryDirectory() as tmpdir:
    bp1 = Image.new("RGB", (200, 200), (230, 230, 235))
    d1 = ImageDraw.Draw(bp1)
    d1.rounded_rectangle([55, 45, 145, 165], radius=18, fill=(25, 25, 30))
    d1.rectangle([75, 105, 125, 145], fill=(45, 45, 50))
    p1 = os.path.join(tmpdir, "bp1.jpg")
    bp1.save(p1, "JPEG")

    bp2 = Image.new("RGB", (200, 200), (210, 205, 200))
    d2 = ImageDraw.Draw(bp2)
    d2.rounded_rectangle([65, 55, 155, 170], radius=16, fill=(32, 32, 36))
    d2.rectangle([85, 112, 132, 150], fill=(55, 55, 60))
    p2 = os.path.join(tmpdir, "bp2.png")
    bp2.save(p2, "PNG")

    shoe = Image.new("RGB", (200, 200), (80, 150, 75))
    d3 = ImageDraw.Draw(shoe)
    d3.ellipse([40, 110, 170, 155], fill=(210, 35, 35))
    p3 = os.path.join(tmpdir, "shoe.jpg")
    shoe.save(p3, "JPEG")

    bp1_feat = ihs.analyze_image(p1)
    bp2_feat = ihs.analyze_image(p2)
    shoe_feat = ihs.analyze_image(p3)

tests = {}
tests["strong_match"] = result(strong_lost, strong_found)
tests["category_only"] = result(category_lost, category_found)
tests["plural_synonym_color_location"] = result(plural_synonym_lost, plural_synonym_found)
tests["description_same_color"] = result(description_lost, description_same_color)
tests["description_different_color"] = result(description_lost, description_diff_color)
tests["location_same"] = result(location_lost, location_near)
tests["location_different"] = result(location_lost, location_distant)
tests["completely_different"] = result(different_lost, different_found)
tests["missing_information"] = result(missing_lost, missing_found)

tests["same_image"] = result(
    dict(strong_lost, image_hash="e8ccd4d4d4d4cce8"),
    dict(strong_found, image_hash="e8ccd4d4d4d4cce8"),
)
tests["similar_image"] = result(
    dict(strong_lost, image_hash="e8ccd4d4d4d4cce8"),
    dict(strong_found, image_hash="e0e8cccccccce8e0"),
)
tests["cv_similar_backpack_photos"] = result(
    dict(plural_synonym_lost, image_hash=bp1_feat["imageHash"], image_embedding=bp1_feat["imageEmbedding"]),
    dict(plural_synonym_found, image_hash=bp2_feat["imageHash"], image_embedding=bp2_feat["imageEmbedding"]),
)
tests["cv_different_photos"] = result(
    dict(plural_synonym_lost, image_hash=bp1_feat["imageHash"], image_embedding=bp1_feat["imageEmbedding"]),
    dict(plural_synonym_found, image_hash=shoe_feat["imageHash"], image_embedding=shoe_feat["imageEmbedding"]),
)

assert tests["strong_match"]["match_percentage"] >= 90
assert tests["category_only"]["scores"]["category"] == 100

assert tests["plural_synonym_color_location"]["scores"]["category"] == 100
assert tests["plural_synonym_color_location"]["scores"]["brand"] == 100
assert tests["plural_synonym_color_location"]["scores"]["color"] >= 70
assert tests["plural_synonym_color_location"]["scores"]["location"] >= 80
assert tests["plural_synonym_color_location"]["match_percentage"] >= 80

assert tests["description_different_color"]["scores"]["color"] == 0.0
assert tests["description_different_color"]["match_percentage"] < tests["description_same_color"]["match_percentage"]

assert tests["location_different"]["match_percentage"] < tests["location_same"]["match_percentage"]
assert tests["location_different"]["scores"]["location"] < tests["location_same"]["scores"]["location"]

assert tests["completely_different"]["match_percentage"] < 25
assert not matcher.find_matches(different_lost, [different_found], limit=10)

assert tests["missing_information"]["match_percentage"] == 0
assert "Insufficient item information" in " ".join(tests["missing_information"]["reasons"])

assert tests["same_image"]["scores"]["image"] >= 95
assert tests["similar_image"]["scores"]["image"] > 0
assert tests["cv_similar_backpack_photos"]["scores"]["image"] >= 60
assert tests["cv_different_photos"]["scores"]["image"] < 30
assert tests["cv_similar_backpack_photos"]["match_percentage"] > tests["cv_different_photos"]["match_percentage"]

print(json.dumps(tests, indent=2))
