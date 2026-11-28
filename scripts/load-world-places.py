#!/usr/bin/env python3
"""
Loads GeoNames populated places into public.world_places (see
supabase/migrations/20261128230000_world_places.sql).

  1. Download and unzip (from https://download.geonames.org/export/dump/):
       allCountries.zip  -> allCountries.txt
       admin1CodesASCII.txt
  2. SUPABASE_ACCESS_TOKEN=<personal access token> \
     python3 scripts/load-world-places.py <project-ref> <dir-with-the-two-files> [--start-chunk N]

Idempotent (ON CONFLICT DO NOTHING), so an interrupted run can simply be restarted
(--start-chunk skips chunks already sent). Uses the Supabase Management API SQL endpoint.

GeoNames data is CC BY 4.0 - keep the attribution in the app.
"""
import json
import os
import sys
import time
import unicodedata
import urllib.error
import urllib.request

SKIP_CODES = {'PPLH', 'PPLQ', 'PPLW', 'PPLCH'}  # historical, abandoned, destroyed
CHUNK = 20000


def rank_for(code: str) -> int:
    if code == 'PPLC':
        return 0
    if code in ('PPLA', 'PPLG'):
        return 1
    if code == 'PPLA2':
        return 2
    if code == 'PPLA3':
        return 3
    if code == 'PPLX':
        return 5
    return 4


def ascii_key(name: str, ascii_name: str) -> str:
    base = ascii_name or name
    base = unicodedata.normalize('NFKD', base).encode('ascii', 'ignore').decode('ascii') or name
    return ' '.join(base.lower().split())


def load_admin1(path: str) -> dict:
    out = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            p = line.rstrip('\n').split('\t')
            if len(p) >= 2:
                out[p[0]] = p[1]
    return out


def rows(path: str, admin1: dict):
    with open(path, encoding='utf-8') as f:
        for line in f:
            p = line.rstrip('\n').split('\t')
            if len(p) < 15 or p[6] != 'P' or p[7] in SKIP_CODES:
                continue
            cc = p[8].strip().upper()
            if len(cc) != 2:
                continue
            try:
                gid = int(p[0])
                lat = round(float(p[4]), 5)
                lon = round(float(p[5]), 5)
                pop = int(p[14] or 0)
            except ValueError:
                continue
            name = p[1].strip()
            if not name:
                continue
            key = ascii_key(name, p[2].strip())
            yield [gid, cc, name, admin1.get(f'{cc}.{p[10]}'), lat, lon, min(pop, 2_000_000_000), rank_for(p[7]), key]


def run_sql(ref: str, token: str, query: str) -> None:
    req = urllib.request.Request(
        f'https://api.supabase.com/v1/projects/{ref}/database/query',
        data=json.dumps({'query': query}).encode(),
        headers={'Authorization': f'Bearer {token}', 'Content-Type': 'application/json', 'User-Agent': 'world-places-loader'},
        method='POST',
    )
    for attempt in range(6):
        try:
            urllib.request.urlopen(req, timeout=300).read()
            return
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError) as e:
            detail = e.read().decode()[:300] if isinstance(e, urllib.error.HTTPError) else str(e)
            if attempt == 5:
                raise RuntimeError(detail)
            time.sleep(3 * (attempt + 1))


def insert_sql(chunk: list) -> str:
    payload = json.dumps(chunk, ensure_ascii=False, separators=(',', ':'))
    assert '$wp$' not in payload
    return (
        'insert into public.world_places (id, country_code, name, admin1, latitude, longitude, population, rank, search_key) '
        "select (r->>0)::int, r->>1, r->>2, r->>3, (r->>4)::real, (r->>5)::real, (r->>6)::int, (r->>7)::smallint, r->>8 "
        f'from jsonb_array_elements($wp${payload}$wp$::jsonb) r on conflict (id) do nothing;'
    )


def main() -> None:
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    ref, folder = sys.argv[1], sys.argv[2]
    start = int(sys.argv[sys.argv.index('--start-chunk') + 1]) if '--start-chunk' in sys.argv else 0
    token = os.environ.get('SUPABASE_ACCESS_TOKEN')
    if not token:
        sys.exit('Set SUPABASE_ACCESS_TOKEN')
    admin1 = load_admin1(os.path.join(folder, 'admin1CodesASCII.txt'))
    chunk, n, sent, t0 = [], 0, 0, time.time()
    for row in rows(os.path.join(folder, 'allCountries.txt'), admin1):
        chunk.append(row)
        if len(chunk) == CHUNK:
            if n >= start:
                run_sql(ref, token, insert_sql(chunk))
                sent += len(chunk)
            n += 1
            chunk = []
            if n % 10 == 0:
                print(f'chunk {n}  rows sent {sent}  {time.time() - t0:.0f}s', flush=True)
    if chunk and n >= start:
        run_sql(ref, token, insert_sql(chunk))
        sent += len(chunk)
    print(f'done: {sent} rows in {time.time() - t0:.0f}s', flush=True)


if __name__ == '__main__':
    main()
