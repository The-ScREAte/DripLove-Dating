"""Read-only regression checks for the selected settings and pricing fixes."""
import json
import os
import pathlib
import urllib.request

env = dict(os.environ)
for line in pathlib.Path('.env').read_text().splitlines():
    if '=' in line and not line.startswith('#'):
        key, value = line.split('=', 1)
        env.setdefault(key.strip(), value.strip().strip('"').strip("'"))

base = env['VITE_SUPABASE_URL'].rstrip('/') + '/rest/v1/'
key = env['VITE_SUPABASE_PUBLISHABLE_KEY']

def read(path, body=None):
    request = urllib.request.Request(
        base + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'apikey': key, 'Authorization': 'Bearer ' + key,
                 'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(request) as response:
        return json.load(response)

prices = read('rpc/get_public_plan_prices', {})
allowed_price_fields = {'default_international_price', 'default_international_currency',
                        'gold_price', 'silver_week_price', 'gold_week_price', 'africa_discount_usd'}
assert len(prices) == 1, 'Expected the current price list'
assert set(prices[0]) == allowed_price_fields, 'Operational payment fields exposed'
assert read('payment_config?select=id') == [], 'Full payment configuration exposed'
settings = read('app_settings?select=id')
assert {row['id'] for row in settings} == {'ad_rates', 'paystack_mode', 'stripe_mode', 'promo_code_enabled'}, 'Unexpected public setting access'
print('PASS: current prices available, payment configuration hidden, settings allowlist enforced')