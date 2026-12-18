#!/bin/sh
# Corre todos os testes: bridge (Python), parser/frame (Node) e A2S ao vivo.
set -e
cd "$(dirname "$0")/.."
echo '== bridge =='
python3 tests/test_bridge.py
echo '== js =='
node tests/js_test.mjs
echo '== a2s ao vivo (precisa de internet) =='
python3 tests/test_live_a2s.py
