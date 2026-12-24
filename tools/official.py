"""Search operator-approved company profiles. No scripts or PDF-derived requests."""
import argparse
import copy
from datetime import datetime, timezone
from html.parser import HTMLParser
import http.client
import ipaddress
import json
from pathlib import Path
import re
import socket
import ssl
from urllib.parse import urlsplit, urljoin

FIELDS = ('company_name', 'representative', 'title', 'address', 'phone')
DISCOVERY_FIELDS = (*FIELDS, 'fax', 'url')
LABELS = {'会社名':'company_name', '商号':'company_name', '法人名':'company_name', '企業名':'company_name', '正式社名':'company_name', '正式商号':'company_name',
          '代表者':'representative', '代表者名':'representative', '役職':'title',
          '所在地':'address', '住所':'address', '本社所在地':'address', '本社':'address', '本店所在地':'address',
          '電話':'phone', '電話番号':'phone', 'TEL':'phone', '代表電話番号':'phone', '代表番号':'phone',
          'FAX':'fax', 'FAX番号':'fax', 'ＦＡＸ':'fax', 'ＦＡＸ番号':'fax',
          'ファクス':'fax', 'ファクス番号':'fax', 'ファックス':'fax', 'ファックス番号':'fax',
          'URL':'url', 'ＵＲＬ':'url', 'ホームページ':'url', 'ウェブサイト':'url', 'WEBサイト':'url', '公式サイト':'url'}
TITLE = re.compile(r'^(代表取締役社長|代表取締役会長|代表取締役|代表理事|理事長|院長|社長)\s*(.*)$')
# The official profile may list several representatives, spaces between title
# components, or a bilingual company-name cell. Keep distinct values; do not
# treat concatenated people as a single person's name.
OFFICIAL_ROLE = re.compile(r'^(代表取締役(?:\s*(?:会長(?:\s*兼\s*取締役会議長)?|社長(?:\s*執行役員)?|フェロー))?(?:\s*CEO)?|代表理事|理事長|院長|社長)')
LATIN_ALIAS = re.compile(r'\s*[（(](?:英語名|英文名|英訳名)?\s*[A-Za-z][A-Za-z0-9 ,.&\-()]*[）)]\s*$')
LIMIT = 2_000_000


def validate(url):
    if not re.fullmatch(r'https://[a-zA-Z0-9.-]+(?:/[A-Za-z0-9_./%~-]*)?', url):
        raise ValueError('Use an explicit HTTPS profile URL without parameters')
    parsed = urlsplit(url)
    if not parsed.hostname or '.' not in parsed.hostname or parsed.hostname.endswith('.'):
        raise ValueError('Invalid host')
    return parsed


def download(url):
    parsed = validate(url)
    host = parsed.hostname
    # Connect to the inspected address, keeping TLS SNI and certificate checks on the original host.
    addresses = socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)
    ip = ipaddress.ip_address(addresses[0][4][0])
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        raise ValueError('Non-public address')
    conn = http.client.HTTPSConnection(host, timeout=8)
    try:
        with socket.create_connection((str(ip), 443), timeout=8) as sock:
            conn.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
            conn.request('GET', parsed.path or '/', headers={'Accept':'text/html'})
            response = conn.getresponse()
            if response.status != 200 or response.headers.get_content_type() != 'text/html':
                raise ValueError('No HTML profile')
            raw = response.read(LIMIT+1)
            if len(raw) > LIMIT:
                raise ValueError('Profile too large')
            return raw.decode(response.headers.get_content_charset() or 'utf-8')
    finally:
        conn.close()


class Profile(HTMLParser):
    """Extract label/value cells in tables or definition lists."""
    def __init__(self):
        super().__init__()
        self.links = []
        self.anchor = None
        self.cells = []
        self.hidden = 0
        self.buffer = None

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'template', 'noscript'):
            self.hidden += 1
        if self.hidden:
            return
        if tag == 'a':
            self.anchor = [dict(attrs).get('href') or '', '']
        if tag in ('tr', 'dl', 'table'):
            self.cells.append('')
        if tag == 'br' and self.buffer is not None:
            self.buffer.append('\n')
        if tag in ('th', 'td', 'dt', 'dd'):
            self.buffer = []

    def handle_data(self, text):
        if not self.hidden and self.anchor is not None:
            self.anchor[1] += text
        if not self.hidden and self.buffer is not None:
            self.buffer.append(text)

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'template', 'noscript'):
            self.hidden = max(0, self.hidden-1)
        elif tag == 'a' and self.anchor:
            self.links.append(self.anchor)
            self.anchor = None
        elif not self.hidden and tag in ('th','td','dt','dd') and self.buffer is not None:
            self.cells.append('\n'.join(' '.join(line.split()) for line in ''.join(self.buffer).splitlines() if line.strip()))
            self.buffer = None


def profile_links(url, html):
    parser = Profile()
    parser.feed(html)
    for href, label in parser.links:
        if not re.fullmatch(r'会社概要|企業概要|法人概要|会社情報|企業情報|団体概要|病院概要', ''.join(label.split())):
            continue
        try:
            target = urljoin(url, href)
            if validate(target).netloc == validate(url).netloc:
                yield target
        except ValueError:
            continue


def profile(html):
    parser = Profile()
    parser.feed(html)
    parser.close()
    values = {f:set() for f in DISCOVERY_FIELDS}
    for raw_label, raw_value in zip(parser.cells, parser.cells[1:]):
        label = ''.join(raw_label.split()).rstrip('：:')
        value = raw_value.strip()
        if not value or len(value) > 512:
            continue
        field = LABELS.get(label) or LABELS.get(label.upper())
        role_label = raw_label.strip().rstrip('：:')
        if OFFICIAL_ROLE.fullmatch(role_label):
            # "代表取締役" can be a group heading, not a person's role.
            # If the value contains an explicit role, prefer that role.
            field = 'representative'
        if field == 'company_name':
            value = LATIN_ALIAS.sub('', value).strip()
        if field == 'representative':
            # A line break may separate a name from another representative.
            # Use full explicit roles when available; otherwise avoid joining
            # multiple lines into one synthetic personal name.
            people = value.splitlines()
            for person in people:
                person = person.strip()
                role = OFFICIAL_ROLE.match(person)
                if role:
                    name = person[role.end():].strip()
                    if name and not OFFICIAL_ROLE.search(name):
                        values['title'].add(role[0])
                        values['representative'].add(name)
                elif len(people) == 1:
                    if OFFICIAL_ROLE.fullmatch(role_label):
                        values['title'].add(role_label)
                    values['representative'].add(person)
                else:
                    # Unstructured line: cannot safely establish its role.
                    values['representative'].add(person)
            continue
        if field == 'fax' and not _fax_digits(value):
            continue
        if field == 'url' and not _website_value(value):
            continue
        if field and value:
            values[field].add(value.replace('\n', ' '))
    return values


# Recognize explicitly labelled domestic phone numbers even when printed
# vertically in kanji with no space after 電話. Keep the literal ink value.
_PHONE_LABEL = r'(?:電話(?:番号)?|フリーダイ[ヤア]ル|ﾌﾘｰﾀﾞｲﾔﾙ|ﾌﾘｰﾀﾞｲｱﾙ|(?<![A-Za-zＡ-Ｚａ-ｚ])[TＴ][EＥ][LＬ]|[☎℡])'
_PHONE_QUALIFIER = r'(?:[ \t　]*[（(](?:代表|直通|本社|本店|総合案内)[）)])?'
_PHONE_CHARS = r'0-9０-９〇○零一二三四五六七八九()（）.．‐‑－−―ー─│｜|–—'
_PHONE_PATTERN = re.compile(_PHONE_LABEL + _PHONE_QUALIFIER + r'[ \t　：:=.．\r\n]*([' + _PHONE_CHARS + r'-][' + _PHONE_CHARS + r' \t　-]*)', re.I)
_FAX_PATTERN = re.compile(r'(?:[FＦ][AＡ][XＸ]|ファックス|ファクス)(?:番号)?' + r'[ \t　：:=\r\n]*([' + _PHONE_CHARS + r'-][' + _PHONE_CHARS + r' \t　-]*)', re.I)
_BARE_PHONE_DIGIT = r'[0-9０-９〇○零一二三四五六七八九]'
_BARE_PHONE_SEP = r'[.．‐‑－−―ー─│｜|–—-]'
_BARE_PHONE = re.compile(rf'(?:{_BARE_PHONE_DIGIT}{{2,5}}{_BARE_PHONE_SEP}{_BARE_PHONE_DIGIT}{{1,4}}{_BARE_PHONE_SEP}|[（(]{_BARE_PHONE_DIGIT}{{2,5}}[）)]{_BARE_PHONE_DIGIT}{{1,4}}{_BARE_PHONE_SEP}?){_BARE_PHONE_DIGIT}{{4}}(?:番)?')
_PHONE_DIGITS = str.maketrans('０１２３４５６７８９〇○零一二三四五六七八九', '0123456789000123456789')
_PHONE_SEPARATORS = re.compile(r'[\s()（）.．‐‑－−―ー─│｜|–—-]')


def _fax_digits(value):
    if not re.fullmatch(r'[' + _PHONE_CHARS + r' \t　-]+(?:番)?', value):
        return None
    digits = _PHONE_SEPARATORS.sub('', value.removesuffix('番').translate(_PHONE_DIGITS))
    return digits if re.fullmatch(r'0[0-9]{9,10}', digits) else None


def printed_faxes(text):
    values = {}
    for match in _FAX_PATTERN.finditer(text):
        if not re.search(r'[ \t　]$', match[1]) and re.match(r'[A-Za-zＡ-Ｚａ-ｚ0-9０-９]', text[match.end():]):
            continue
        raw = match[1].strip()
        if digits := _fax_digits(raw):
            values.setdefault(digits, raw)
    return values


def _website_value(value):
    # Only explicit, whole printed web addresses. Never fetch these values.
    if not re.fullmatch(r'(?:https?://|www\.)[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:[/?#][A-Za-z0-9._~:/?\#\[\]@!$&()*+,;=%-]*)?', value, re.I):
        return False
    try:
        parsed = urlsplit(value if '://' in value else 'https://' + value)
        return bool(parsed.hostname and '.' in parsed.hostname and not parsed.username and not parsed.password
                    and not value.endswith(('.', ',', ';', ')')) and (parsed.port is None or parsed.port > 0))
    except ValueError:
        return False


def printed_websites(text):
    values = set()
    for line in text.splitlines():
        raw = re.sub(r'^(?:URL|ＵＲＬ|ホームページ|ウェブサイト|WEB(?:サイト)?|公式サイト)[：:\s]+', '', line.strip(), flags=re.I)
        if _website_value(raw):
            values.add(raw)
    return values


def printed_phones(text):
    values = {}
    for match in _PHONE_PATTERN.finditer(text):
        if not re.search(r'[ \t　]$', match[1]) and re.match(r'[A-Za-zＡ-Ｚａ-ｚ0-9０-９]', text[match.end():]):
            continue
        raw = match[1].strip()
        digits = _PHONE_SEPARATORS.sub('', raw.translate(_PHONE_DIGITS))
        if re.fullmatch(r'0[0-9]{9,10}', digits):
            values.setdefault(digits, raw)
    fax = {_PHONE_SEPARATORS.sub('', m[1].strip().translate(_PHONE_DIGITS))
           for m in _FAX_PATTERN.finditer(text)}
    for line in text.splitlines():
        raw = line.strip()
        if _BARE_PHONE.fullmatch(raw):
            digits = _PHONE_SEPARATORS.sub('', raw.removesuffix('番').translate(_PHONE_DIGITS))
            if re.fullmatch(r'0[0-9]{9,10}', digits) and digits not in fax:
                values.setdefault(digits, raw)
    return values


# Standalone Japanese addresses in vertical name-card ads often have no label.
# Use a restrictive line pattern, never infer a locality from prose or a venue.
_BARE_LOCALITY = re.compile(r'^[\u3400-\u9fff\u3040-\u30ff々ヶー]{1,26}[市区町村郡][\u3400-\u9fff\u3040-\u30ff々ヶー]')
_BARE_NUMBER = re.compile(r'[0-9０-９〇○零一二三四五六七八九十百千]+(?:丁目|番|号|区|[‐‑－−―ー─│｜|–—-]|$)')
_NON_ADDRESS = re.compile(r'電話|FAX|ファックス|https?:|会場|開催|入場|受付|申込|募集|アクセス|徒歩|分以内|円|年[度月]|月[0-9０-９一二三四五六七八九十]+日', re.I)
_OFFICE_LABEL = re.compile(r'^(?:本社|本店|本部|[\w々ヶー]{0,20}(?:支店|支社|支所|営業所|事業所|事務所|工場))(?:住所|所在地)?$|^(?:住所|所在地)$')


_BUILDING_LINE = re.compile(
    r'^(?=.{2,80}$)(?!.*(?:電話|FAX|https?:|募集|開催|会場|受付|円|[。！？!]|株式会社|有限会社|法人|代表|支店|営業所))'
    r'(?:[\u3400-\u9fff\u3040-\u30ff々ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９・＆&（）() \t　-]*'
    r'(?:ビル(?:ディング)?|タワー|マンション|ハイツ|棟|ガーデン|コーポ|レジデンス|センター|プラザ|メゾン|パレス|アパート)'
    r'[\u3400-\u9fff\u30a0-\u30ff々ヶーA-Za-zＡ-Ｚａ-ｚ]{0,12}'
    r'(?:[ \t　]*[0-9０-９〇○零一二三四五六七八九十百千]+(?:階|[FＦ]|号室|号))?'
    r'|[0-9０-９〇○零一二三四五六七八九十百千]+(?:階|[FＦ]|号室))$')
_ATTACHED_OFFICE = re.compile(
    r'^(本社|本店|本部|住所|所在地|[\w々ヶー]{0,20}?(?:支店|支社|支所|営業所|事業所|事務所|工場))'
    r'(?:所在地|住所)?[ \t　：:]*(.+)$')


def _bare_address(line):
    value = re.sub(r'^〒[0-9０-９]{3}[-－‐ー]?[0-9０-９]{4}[ \t　]*', '', line)
    if (len(value) <= 120 and _BARE_LOCALITY.match(value) and _BARE_NUMBER.search(value)
            and not re.search(r'[。！？!／/]', value) and not _NON_ADDRESS.search(value)):
        return value
    return None


def printed_addresses(text):
    candidates = set()
    consumed = set()
    lines = [line.strip() for line in text.splitlines() if line.strip()]

    def extend(value, index):
        for j in range(index + 1, min(len(lines), index + 3)):
            if not _BUILDING_LINE.fullmatch(lines[j]):
                break
            value += '\n' + lines[j]
            consumed.add(j)
        return value

    for i, line in enumerate(lines):
        if i in consumed:
            continue
        inline = re.match(r'^([^ \t　：:]{1,30})[ \t　：:]+(.+)$', line)
        if inline and _OFFICE_LABEL.fullmatch(inline[1]):
            candidates.add(extend(inline[2].strip(), i))
            continue
        if _OFFICE_LABEL.fullmatch(line) and i + 1 < len(lines):
            if _bare_address(lines[i + 1]):
                candidates.add(extend(lines[i + 1], i + 1))
                consumed.add(i + 1)
            continue
        attached = _ATTACHED_OFFICE.match(line)
        if attached and _bare_address(attached[2]):
            candidates.add(extend(attached[2], i))
            continue
        if i and re.match(r'^(?:会場|開催場所|集合場所|アクセス|地図)(?:[：:]|$)', lines[i - 1]):
            continue
        value = _bare_address(line)
        if value:
            candidates.add(extend(value, i))
    return candidates


def printed_values(text):
    values = {f:set() for f in DISCOVERY_FIELDS}
    for line in text.splitlines():
        line = line.strip()
        for label, field in LABELS.items():
            match = re.fullmatch(re.escape(label)+r'[：:\s]+(.+)', line)
            if match:
                value = match[1]
                if field == 'representative' and (parts := TITLE.match(value)):
                    values['title'].add(parts[1])
                    value = parts[2]
                if value:
                    values[field].add(value)
                break
        else:
            if (parts := TITLE.match(line)) and parts[2]:
                values['title'].add(parts[1])
                values['representative'].add(parts[2])
            elif re.fullmatch(r'(?:株式会社|有限会社|合同会社).+|.+(?:株式会社|有限会社|合同会社)', line):
                values['company_name'].add(line)
    values['address'] = printed_addresses(text)
    values['phone'] = set(printed_phones(text).values())
    values['fax'] = set(printed_faxes(text).values())
    values['url'] = printed_websites(text)
    return {k:next(iter(v)) for k,v in values.items() if len(v)==1}


def enrich(review, registry, load=download):
    result = copy.deepcopy(review)
    slots = {s['slot_id']:s for s in result['slots']}
    if len(slots) != len(result['slots']) or not set(registry) <= slots.keys():
        raise ValueError('Unknown or duplicate slot')
    facts = result.setdefault('facts', [])
    if any(f['slot_id'] in registry for f in facts):
        raise ValueError('Refusing to overwrite existing facts')
    for sid, spec in registry.items():
        s = slots[sid]
        if not set(spec.get('printed', {})) <= set(FIELDS):
            raise ValueError('Unsupported field')
        if s['review'] != 'approved' or not s['advertiser'].strip() or spec['advertiser'] != s['advertiser']:
            raise ValueError('Unapproved or mismatched advertiser')
        if not 1 <= len(spec['urls']) <= 5:
            raise ValueError('Expected 1-5 approved pages per slot')
        for url in spec['urls']:
            validate(url)
    cache = {}
    for sid, spec in registry.items():
        s = slots[sid]
        printed = printed_values(s['original_text'])
        printed.update(spec.get('printed', {}))
        evidence = {f:{} for f in FIELDS}
        logs = []
        queue = list(dict.fromkeys(spec['urls']))
        for url in queue:
            if url not in cache:
                try:
                    html = load(url)
                    parsed = profile(html)
                    links = list(profile_links(url, html))
                except (OSError, ValueError, LookupError, http.client.HTTPException):
                    parsed, links = None, []
                cache[url] = parsed, links, datetime.now(timezone.utc).isoformat(timespec='seconds')
            parsed, links, timestamp = cache[url]
            if spec.get('discover') is True and url in spec['urls']:
                for link in links:
                    if link not in queue and len(queue) < 5:
                        queue.append(link)
            accepted = parsed and parsed['company_name'] == {s['advertiser']}
            outcome = '取得失敗' if parsed is None else ('法人名一致' if accepted else '法人名不一致または不明')
            logs.append(dict(query=url, checked_at=timestamp, outcome=outcome))
            if not accepted:
                continue
            for field in FIELDS:
                values = parsed[field]
                for value in sorted(values):
                    evidence[field].setdefault(value, []).append(dict(url=url, checked_at=timestamp,
                        claim=f"{s['advertiser']} / {field} = {value}"))
        for field, matches in evidence.items():
            fact = dict(slot_id=sid, field=field, search_log=logs)
            if printed.get(field):
                fact['printed_value'] = printed[field]
            if len(matches) != 1:
                fact.update(unavailable='unverifiable', reason='公式値が競合' if matches else '法人名または対象項目を確認できません')
                fact['sources'] = [src for group in matches.values() for src in group][:8]
            else:
                value, sources = next(iter(matches.items()))
                fact.update(official_value=value, sources=sources)
            facts.append(fact)
    result['reviewedAt'] = datetime.now(timezone.utc).isoformat(timespec='seconds')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('review', type=Path)
    parser.add_argument('registry', type=Path)
    parser.add_argument('--fetch-approved', action='store_true', required=True)
    args = parser.parse_args()
    inputs = [json.loads(p.read_text(encoding='utf8')) for p in (args.review, args.registry)]
    print(json.dumps(enrich(*inputs), ensure_ascii=False, indent=2))
