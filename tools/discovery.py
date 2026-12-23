"""Look up approved names only. Results are untrusted leads, never approved facts."""
from datetime import datetime, timezone
import http.client
import json
import os
import re
import sys
import time
from urllib.parse import urlencode

if __package__:
    from .official import download, profile, profile_links, validate, printed_values
else:
    from official import download, profile, profile_links, validate, printed_values

MAX_NAMES = 12
MAX_PAGES = 24
MAX_BYTES = 1_000_000
FAILURES = (http.client.HTTPException, OSError, ValueError, LookupError)


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def brave(name):
    """No URL, key, request options or query operators supplied by the caller."""
    params = urlencode(dict(q=f'"{name}" 公式 会社概要', country='jp', search_lang='jp', count=8))
    conn = http.client.HTTPSConnection('api.search.brave.com', timeout=6)
    try:
        conn.request('GET', '/res/v1/web/search?'+params, headers={
            'Accept':'application/json', 'X-Subscription-Token':os.environ['BRAVE_SEARCH_API_KEY']})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError('Search failed')
        body = response.read(MAX_BYTES+1)
        if len(body) > MAX_BYTES:
            raise ValueError('Search response too large')
        data = json.loads(body)
        if not isinstance(data, dict) or not isinstance(data.get('web', {}), dict):
            raise ValueError('Invalid search response')
        rows = data.get('web', {}).get('results', [])
        if not isinstance(rows, list):
            raise ValueError('Invalid search rows')
        return [row['url'] for row in rows[:8] if isinstance(row, dict)
                and isinstance(row.get('url'), str)]
    finally:
        conn.close()


def safe_candidate(url):
    if len(url) > 512 or '%' in url:
        return False
    try:
        host = validate(url).hostname
    except ValueError:
        return False
    # No arbitrary file downloads, tracking queries, directory or social network leads.
    excluded = ('facebook.com','instagram.com','x.com','twitter.com','youtube.com',
                'linkedin.com','itp.ne.jp','wikipedia.org','go.jp','supabase.co','onrender.com')
    if not re.fullmatch(r'[a-z0-9.-]+\.[a-z]{2,63}',host):
        return False
    return not any(host == d or host.endswith('.'+d) for d in excluded) and not re.search(
        r'\.(pdf|zip|docx?|xlsx?|exe|png|jpe?g)$', url, re.I)


def one_character_apart(a, b):
    """Only a single insertion, deletion, or substitution; preserve kanji variants."""
    a, b = ''.join(a.split()), ''.join(b.split())
    if a == b or abs(len(a)-len(b)) > 1 or min(len(a),len(b)) < 5:
        return False
    if len(a) == len(b):
        return sum(x != y for x,y in zip(a,b)) == 1
    if len(a) > len(b):
        a,b = b,a
    i = next((i for i,(x,y) in enumerate(zip(a,b)) if x != y),len(a))
    return a[i:] == b[i+1:]


def discover(slots, allowed, search=brave, load=download, seconds=40):
    deadline = time.monotonic()+seconds
    pages, lookups = {}, {}

    def lookup(name):
        if len(lookups) >= MAX_NAMES or time.monotonic() >= deadline:
            return dict(state='budget_exhausted')
        try:
            seeds = list(dict.fromkeys(url for url in search(name) if safe_candidate(url)))[:5]
        except FAILURES:
            return dict(state='search_failed', checked_at=now())

        queue = list(seeds)
        observations, profiles = [], []
        for url in queue:
            if url not in pages:
                if len(pages) >= MAX_PAGES or time.monotonic() >= deadline:
                    return dict(state='budget_exhausted', observations=observations)
                try:
                    html = load(url)
                    parsed = profile(html)
                    links = [link for link in profile_links(url, html) if safe_candidate(link)]
                    pages[url] = (parsed, links, now())
                except FAILURES:
                    pages[url] = (None, [], now())
            fields, links, timestamp = pages[url]
            if url in seeds:
                for link in links:
                    if link not in queue and len(queue) < 8:
                        queue.append(link)
            exact = fields is not None and fields['company_name'] == {name}
            near = fields is not None and len(fields['company_name']) == 1 and one_character_apart(name,next(iter(fields['company_name'])))
            state = 'name_match' if exact else 'near_name' if near else 'fetch_failed' if fields is None else 'identity_unconfirmed'
            observations.append(dict(query=url, checked_at=timestamp, outcome=state))
            if exact or near:
                profiles.append(dict(url=url, checked_at=timestamp, match_kind='exact' if exact else 'near',
                                     fields={k:sorted(v)[:2] for k,v in fields.items()}))
        status = 'searched' if seeds else 'no_candidates'
        if observations and all(o['outcome']=='fetch_failed' for o in observations):
            status = 'fetch_failed'
        return dict(state=status, checked_at=now(),
                    observations=observations, profiles=profiles)

    results = []
    for slot in slots:
        name = slot['advertiser'].strip()
        text = slot['original_text']
        printed = printed_values(text)
        entry = dict(slot_id=slot['slot_id'], printed=printed)
        results.append(entry)
        if not name or ''.join(name.split()) not in ''.join(text.split()) or not re.fullmatch(
                r'[一-龥々ヶぁ-んァ-ヿーＡ-Ｚａ-ｚ０-９A-Za-z0-9＆&・（）() 　-]{2,100}', name):
            entry['state'] = 'identity_unconfirmed'
        elif name not in allowed:
            entry['state'] = 'not_authorized'
        else:
            if name not in lookups:
                lookups[name] = lookup(name)
            entry.update(lookups[name])
    return results


if __name__ == '__main__':
    payload = json.load(sys.stdin)
    print(json.dumps(discover(payload['slots'], set(payload['allowed'])),ensure_ascii=False))
