#!/usr/bin/env python3
"""Install outbound sync in the user Library, independent of removable volumes."""
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
from urllib.parse import urlparse
from urllib.request import urlopen

root = Path(__file__).resolve().parents[1]
source_config = root / '.local/bridge.json'
data = json.loads(source_config.read_text())
url = data['api_base'].rstrip('/')
if urlparse(url).scheme != 'https':
    raise SystemExit('请先将 .local/bridge.json 的 api_base 配置为已部署的 HTTPS 后端。')
with urlopen(url + '/api/health', timeout=30) as response:
    if not json.load(response).get('ok'):
        raise SystemExit('后端健康检查未通过')

# launchd cannot reliably open logs/scripts on a removable volume. Keep the
# small runtime and credentials in the user's Library, with private permissions.
runtime = Path.home() / 'Library/Application Support/HualongZhenjing'
runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
runtime.chmod(0o700)
script = runtime / 'bridge.py'
config = runtime / 'bridge.json'
shutil.copyfile(root / 'scripts/bridge.py', script)
script.chmod(0o600)
config.write_text(json.dumps(data, ensure_ascii=False, indent=2))
config.chmod(0o600)
subprocess.run([sys.executable, str(script), '--config', str(config)], check=True)

label = 'com.hualong-zhenjing.sync'
path = Path.home() / 'Library/LaunchAgents' / f'{label}.plist'
path.parent.mkdir(parents=True, exist_ok=True)
service = {
    'Label': label,
    'ProgramArguments': [sys.executable, str(script), '--config', str(config)],
    'RunAtLoad': True,
    'StartInterval': 60,
    'WorkingDirectory': str(runtime),
    'StandardOutPath': str(runtime / 'bridge.log'),
    'StandardErrorPath': str(runtime / 'bridge-error.log'),
    'ProcessType': 'Background',
    'Umask': 0o077,
}
path.write_bytes(plistlib.dumps(service))
path.chmod(0o600)
subprocess.run(['launchctl', 'bootout', f'gui/{os.getuid()}/{label}'], capture_output=True)
subprocess.run(['launchctl', 'bootstrap', f'gui/{os.getuid()}', str(path)], check=True)
print(f'已安装每分钟检查同步的 LaunchAgent，运行目录：{runtime}')
print('原 Hermes 定时任务保持原样。更新桥接代码或配置后，重新运行本安装器。')
