#!/bin/zsh
set -eu
cd -- "${0:A:h}/tests/fixtures"
print '请在装有 jimmytranslate 的 Chrome 中打开 http://127.0.0.1:41735/'
print '按 Control-C 可停止本地样例服务。'
exec python3 -m http.server 41735 --bind 127.0.0.1
