"""Turn an .xlsx export of the Google Sheet "Ella's Recipe Book - ingredients and recipe lines"
into content/costing/review-data.json, which the internal review page (/admin/costing) reads.

Usage: python3 -I scripts/costing/sync_review.py path/to/export.xlsx

Sheet: https://docs.google.com/spreadsheets/d/1nxLPJA8bDqIIet4ve654CwBmeKaIwAJ68pODDclderk
Per recipe it keeps the totals (Recipe totals tab) and every ingredient line with its cost (Lines tab),
plus which product the price came from (Ingredients tab, column P) and when it was priced (column N).
"""
import json, os, sys, datetime
from openpyxl import load_workbook

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = f'{ROOT}/content/costing/review-data.json'

def num(x):
    try:
        return round(float(x), 2)
    except (TypeError, ValueError):
        return None

def main(path):
    wb = load_workbook(path, data_only=True, read_only=True)
    ing = {}
    for r in wb['Ingredients'].iter_rows(min_row=2, values_only=True):
        if not r or not r[1]:
            continue
        r = list(r) + [None] * 21
        ing[r[1]] = dict(pack=num(r[4]), unit=r[5], price=num(r[6]), updated=r[13],
                         product=r[15] or None)
    recipes = {}
    for r in wb['Recipe totals'].iter_rows(min_row=2, values_only=True):
        if not r or not r[0] or not r[10]:
            continue
        recipes[r[10]] = dict(title=r[0], serves=num(r[1]), total=num(r[2]), per_serve=num(r[3]),
                              for_two=num(r[4]), status=r[5], n_lines=r[6], costed=r[7],
                              need_price=r[8], no_amount=r[9], lines=[])
    for r in wb['Lines'].iter_rows(min_row=2, values_only=True):
        if not r or not r[11] or r[11] not in recipes:
            continue
        i = ing.get(r[2]) if r[2] else None
        recipes[r[11]]['lines'].append(dict(
            group=r[1], ingredient=r[2], amount=num(r[3]), unit=r[4], needed=r[6], status=r[7],
            cost=num(r[8]), shown_as=r[9], written=r[10],
            product=(i or {}).get('product'), priced=(i or {}).get('updated'),
            pack=(i or {}).get('pack'), pack_unit=(i or {}).get('unit'), pack_price=(i or {}).get('price')))
    data = dict(synced_at=datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=5, minutes=30))).strftime('%d %b %Y, %H:%M IST'),
                recipes=recipes)
    with open(OUT, 'w') as f:
        json.dump(data, f, ensure_ascii=False, indent=0)
    print(f'{len(recipes)} recipes, {sum(len(v["lines"]) for v in recipes.values())} lines -> {OUT}')

if __name__ == '__main__':
    main(sys.argv[1])
