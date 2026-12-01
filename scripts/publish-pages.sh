#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo '请先提交修改，再发布。' >&2
  exit 1
fi
npm test
python3 -m unittest discover -s tests -p 'test_*.py'
node --check public/app.js
pages_commit=$(git subtree split --prefix public HEAD)
git -c http.version=HTTP/1.1 push origin "$pages_commit:refs/heads/gh-pages"
echo 'Pages 分支已更新，请核对 GitHub Pages 构建结果。'
