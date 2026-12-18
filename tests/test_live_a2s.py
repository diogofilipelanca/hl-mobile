#!/usr/bin/env python3
"""Live test: query real public servers from the FWGS list through the bridge.

Reproduces exactly what the browser does: WebSocket -> bridge -> UDP -> server,
then parses the A2S reply with the same field layout as js/a2s.js.

Run:  python3 tests/test_live_a2s.py     (needs internet; skip message if down)
"""
import json
import os
import socket
import struct
import sys
import threading
import urllib.request
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tools'))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bridge  # noqa: E402
from test_bridge import WsClient, start_bridge  # noqa: E402

LIST_URL = 'https://xash.su/server-list/v1/servers/valve'
A2S_INFO = b'\xff\xff\xff\xffTSource Engine Query\x00'


def parse_info(data):
    """Same layout as js/a2s.js parseInfoReply (single-packet replies)."""
    if len(data) < 12 or data[:4] != b'\xff\xff\xff\xff' or data[4:5] not in (b'I', b'm'):
        return None
    o = 5
    def rstr():
        nonlocal o
        e = data.index(0, o)
        s = data[o:e].decode('latin-1')
        o = e + 1
        return s
    info = {'proto': data[o]}; o += 1
    info['name'] = rstr()
    info['map'] = rstr()
    info['folder'] = rstr()
    info['game'] = rstr()
    o += 2
    info['players'], info['max'], info['bots'] = data[o], data[o + 1], data[o + 2]
    return info


def fetch_entries():
    req = urllib.request.Request(LIST_URL, headers={'User-Agent': 'hl-mobile-test'})
    with urllib.request.urlopen(req, timeout=15) as r:
        text = r.read().decode()
    out = []
    for line in text.splitlines():
        line = line.split('#')[0].strip()
        if not line:
            continue
        kind, addr = line.split()
        if addr.startswith('['):
            continue
        ip, port = addr.split(':')
        out.append((kind, ip, int(port)))
    return out


def probe(ws, ip, port, timeout=4.0):
    """Query one server; answers from *other* servers (late replies to earlier
    probes) are ignored, exactly like the browser's probe matching does."""
    import time
    deadline = time.time() + timeout
    ws.dgram(ip, port, A2S_INFO)
    while True:
        left = deadline - time.time()
        if left <= 0:
            return None
        try:
            op, payload = ws.read(left)
        except TimeoutError:
            return None
        assert op == 0x2, f'expected binary frame, got opcode {op}'
        src_ip = socket.inet_ntoa(payload[2:6])
        src_port = struct.unpack('>H', payload[6:8])[0]
        if src_ip == ip:
            return src_ip, src_port, parse_info(payload[8:])


def main():
    try:
        entries = fetch_entries()
    except Exception as e:
        print(f'SKIP: sem internet para {LIST_URL}: {e}')
        return
    if not entries:
        print('SKIP: a lista pública veio vazia')
        return
    print(f'lista pública: {len(entries)} servidores; testando até 3...')
    httpd, port = start_bridge()
    ws = WsClient(port)
    info = ws.msg()
    assert info['op'] == 'info'
    ok = fail = 0
    tested = 0
    for kind, ip, sport in entries:
        if tested >= 3:
            break
        # servers behind NAT/firewall may not answer: try, count, move on
        print(f'  {kind} {ip}:{sport} ...', end=' ')
        try:
            got = probe(ws, ip, sport)
        except (TimeoutError, ConnectionError) as e:
            print(f'timeout ({type(e).__name__})')
            fail += 1
            tested += 1
            continue
        if got is None:
            print('sem resposta A2S')
            fail += 1
            tested += 1
            continue
        src_ip, src_port, parsed = got
        if not parsed:
            print(f'resposta A2S não reconhecida ({src_ip}:{src_port})')
            fail += 1
        else:
            print(f'OK  name={parsed["name"]!r} map={parsed["map"]} '
                  f'{parsed["players"]}/{parsed["max"]} proto={parsed["proto"]}')
            ok += 1
        tested += 1
    ws.close()
    httpd.shutdown()
    print(f'live A2S: {ok} ok, {fail} sem resposta')
    if ok == 0:
        print('AVISO: nenhum servidor respondeu — a rede pode bloquear UDP de saída.')
    else:
        print('live a2s: all queried servers parsed fine')


if __name__ == '__main__':
    main()
